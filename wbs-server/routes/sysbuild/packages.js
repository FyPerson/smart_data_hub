// routes/sysbuild/packages.js — 项目管理（系统建设记录）模块：内容包与版本、现行总体规划版本编号（C3b）
//   方案 SSOT = docs/local/系统建设记录/系统建设记录_平台集成_方案_20261030_v1.2.md §2.2 不变量 1–4、§2.3（总体规划单一身份）、§4.5、§5.2、§6.2、§6.3、§7。
//   派单 = docs/local/系统建设记录/送审准备/C3b_模块条目内容包_派单_20261030.md。
//
// 工厂 createPackageRoutes(ctx) 返回 { router }。ctx：{ db, logger, readonlyIds, writeRoles }。
//   router 上的路径都以 /sysbuild/ 开头；鉴权与就绪闸门由 index.js 对 /sysbuild 前置。
// 检查顺序固定（§5.3）：参数 400 → 对象存在 404 → 项目可见 404 → 动作权限 403 → 项目状态 409 SYSBUILD_PROJECT_READONLY
//   → 对象状态 409 SYSBUILD_STATE → 业务规则（400 / 409）。权限 / 项目状态 / 对象状态三步全部经 rules.assertOp（OBJECT_OPS + OP_KIND），
//   读接口的逐对象 actions 用 rules.opAllowed 与同一个 target 构造函数——同一张表同一个顺序，前端不推算。
// 本文件只做内容包「草稿期」：建包、建草稿版本、编辑 snapshot。提交确认 / 生效 / 替代是 C4。
'use strict';
const materialsCore = require('./materials-core');
const express = require('express');
const crypto = require('crypto');
const schema = require('./schema');
const rules = require('./rules');
const { makeError } = require('./db');
const { writeEvent } = require('./events');
const confirmCore = require('./confirm-core'); // 依赖只有 rules / db / events，不回头 require 本文件（无环）：提交标志的「必需确认人是否齐全」事实
const entriesCore = require('./entries-core'); // C6a：结项包提交前置 closingFactsOf（entries-core 依赖 rules / db / events / confirm-core，不回头 require 本文件，无环）
const { pendingClosingWork, pendingWorkMessage, scopeAdjustments } = require('./work-core');
const cards = require('./stage-cards');
const { currentScopePlans } = require('./scope-plans');
const { readSubmissionScope, readSubmissionMaterials } = require('./submission-scope');

const SNAPSHOT_MAX_BYTES = 64 * 1024;
const SNAPSHOT_MAX_DEPTH = 64;

function operatorNameOf(user) {
  return (user && (user.display_name || user.username)) || ('user#' + (user && user.id));
}
const invalid = (message, field) => Object.assign(makeError(400, 'SYSBUILD_INVALID_INPUT', message), field ? { field } : {});
const stateError = (message) => makeError(409, 'SYSBUILD_STATE', message);
// 请求体：没有请求体（undefined / null）按空对象；存在却不是普通对象（含数组）→ 400（codex 17 号 L-1）。
function bodyOf(req) {
  const b = req.body;
  if (b === undefined || b === null) return {};
  if (typeof b !== 'object' || Array.isArray(b)) throw invalid('请求体必须是 JSON 对象', 'body');
  return b;
}
function onlyKeys(body, allowed) {
  for (const k of Object.keys(body)) {
    if (!allowed.includes(k)) throw invalid(`不支持的字段 ${k}`, k);
  }
}

// 本项目总体规划包的已生效版本编号（没有则 null）。读接口的 overall_version_id 与 C4a 的「基线随生效形成 / 生效后首次设计划写基线」共用这一处定义。
async function effectiveOverallVersionId(q, projectId) {
  const eff = await q.get(
    `SELECT v.id AS id FROM sysbuild_package_versions v JOIN sysbuild_packages p ON p.id = v.package_id
      WHERE p.project_id = ? AND p.type = 'overall' AND v.status = 'effective' ORDER BY v.id DESC LIMIT 1`,
    [projectId]
  );
  return eff ? eff.id : null;
}

// 本项目立项包的已生效版本编号（没有则 null）。提交总体规划包的 G0 前置（P37）读它：提交标志（读接口 actions.submit）与提交执行都经 versionFactsOf 取这一处。
async function effectiveInitiationVersionId(q, projectId) {
  const eff = await q.get(
    `SELECT v.id AS id FROM sysbuild_package_versions v JOIN sysbuild_packages p ON p.id = v.package_id
      WHERE p.project_id = ? AND p.type = 'initiation' AND v.status = 'effective' ORDER BY v.id DESC LIMIT 1`,
    [projectId]
  );
  return eff ? eff.id : null;
}

// 提交确认的项目级事实（C4a 修订批二 MED-1）：提交标志与提交执行**同源**——两端都用本函数的结果构造 target，由 rules.OBJECT_OPS.package_version_submit 统一判定，
//   端点里不再另写一份「立项包是否生效 / 必需确认人是否齐全」的判断。只对开放提交的包类型（rules.SUBMITTABLE_PACKAGE_TYPES）取：
//   confirmersMissing（P23：null = 齐全，否则 { noParty, missing }）、initiationEffective（P37：只对总体规划包取）与 planMissing（codex 19 号 H-1 / P43：
//   总体规划包提交前应形成基线的节点计划须齐全，null = 齐全，否则缺计划节点的标签数组；form 取 computeFormAndParent 的提交时重算值）。其余类型返回空对象。
//   标志承诺的范围见 rules.js package_version_submit：权限、对象状态、立项前置、确认人齐全、计划齐全。
async function versionFactsOf(q, pkg, ver, project) {
  // parentSuperseded（C5 S-S1c，C4 / C5 交接）：草稿建立时继承的总体规划版本（parent_overall_version_id）已被替代。批次包（第一期没有）；所有类型都取，规则层只在 === true 时拒绝。
  const facts = {};
  if (ver && ver.parent_overall_version_id !== null && ver.parent_overall_version_id !== undefined) {
    const p = await q.get('SELECT status FROM sysbuild_package_versions WHERE id = ?', [ver.parent_overall_version_id]);
    facts.parentSuperseded = !!p && p.status === 'superseded';
  } else facts.parentSuperseded = false;
  if (ver.status !== 'draft' || !rules.SUBMITTABLE_PACKAGE_TYPES.includes(pkg.type)) return facts;
  facts.confirmersMissing = await confirmCore.confirmersMissing(q, pkg.project_id, pkg.type);
  // C6a 待确认互斥（P139）：总体规划 / 批次验收 / 结项三类里（C5 后互斥类型即这三类），项目内已有别的包的待确认版本 → 事实 = 该包的类型（取编号最小的一个，文案只指一个类型），否则 null；
  //   本包自己的版本不会是待确认（提交的是草稿；撤回 / 驳回后再提交时旧版本已是 superseded），所以排除本包只是防御。
  if (rules.EXCLUSIVE_PENDING_PACKAGE_TYPES.includes(pkg.type)) {
    const other = await q.get(
      `SELECT p.type AS type FROM sysbuild_package_versions v JOIN sysbuild_packages p ON p.id = v.package_id
        WHERE p.project_id = ? AND p.type IN (${rules.EXCLUSIVE_PENDING_SQL_LIST}) AND v.status = 'pending' AND p.id <> ? ORDER BY v.id LIMIT 1`,
      [pkg.project_id, pkg.id]
    );
    facts.otherPendingPackage = other ? other.type : null;
  }
  // C6a 结项包提交前置：每个有效批次已正式上线（entries-core.closingFactsOf，p_closing 收口前置读同一个函数）；null = 满足
  if (pkg.type === 'closing') {
    const cf = await entriesCore.closingFactsOf(q, pkg.project_id);
    facts.closingNotReady = cf.notLive.length === 0 ? null : { notLive: cf.notLive.map((b) => b.name) };
    if (facts.closingNotReady === null) {
      facts.missingCards = cards.missingCardNames(cards.missingCards(await cards.loadProjectCards(q, project), false));
      const items = await pendingClosingWork(q, pkg.project_id);
      if (items.length) facts.pendingWork = { code: 'SYSBUILD_STATE', message: pendingWorkMessage(items), pending_work: items };
    }
  }
  if (pkg.type === 'overall') {
    facts.initiationEffective = (await effectiveInitiationVersionId(q, pkg.project_id)) !== null;
    facts.plan = await currentScopePlans(q, pkg.project_id, project.build_type);
    facts.planMissing = facts.plan.blocked;
  }
  // 读动作、提交拦截和写入冻结使用相同的送审范围。
  try {
    facts.submissionScope = await readSubmissionScope(q, pkg, ver);
    const text = facts.submissionScope.snapshot.text;
    facts.hasConfirmationText = typeof text === 'string' && text.trim().length > 0;
    const basis = await cards.submissionBasis(q, pkg, project.build_type, facts.submissionScope.materials);
    facts.initiationBasis = basis.ok ? 'ok' : 'missing';
    facts.pairedBasis = basis.ok;
    facts.basisDeclaration = basis.declaration;
  } catch (error) {
    const exposed = error.code === 'SYSBUILD_INTERNAL'
      || ([400, 409].includes(error.status) && typeof error.code === 'string' && error.code.startsWith('SYSBUILD_'));
    facts.scopeRejection = exposed
      ? { status: error.status, code: error.code, message: error.message, field: error.field }
      : { status: 500, code: 'SYSBUILD_INTERNAL', message: '内部错误' };
  }
  return facts;
}

// 内容包版本动作（编辑 / 提交 / 撤回）的 target 构造：读接口 actions 与写端点（本文件与 confirm.js）共用这一份。
//   facts = versionFactsOf 的结果（只有提交需要；编辑 / 撤回不传）。
const versionTarget = (ver, pkg, batchStatus, facts) => Object.assign({ versionStatus: ver.status, packageType: pkg.type, batchStatus }, facts);
// 建新草稿版本（package_version_create）的 target 构造：读接口 actions.new_version、写端点与 FB-1 B13 的立项通知自动建草稿共用这一份。
const newVersionTarget = (versions, pkg, batchStatus) => ({
  packageType: pkg.type,
  hasDraft: versions.some((v) => v.status === 'draft'),
  hasPending: versions.some((v) => v.status === 'pending'),
  hasEffective: versions.some((v) => v.status === 'effective'),
  batchStatus,
});

// 草稿修订标识（B31，302 H1）：草稿 snapshot_json 文本的 sha256 前 16 位；草稿保存 / 发起带 expected_revision 与此对拍（updated_at 只到秒，不能当修订标识）。
const draftRevision = (snapshotText) => crypto.createHash('sha256').update(String(snapshotText === null || snapshotText === undefined ? '' : snapshotText)).digest('hex').slice(0, 16);

// 提交被挡的结构化原因（B32，302 M1）：内容包版本详情 GET、立项通知 GET 共用。v = rules.checkOp('package_version_submit', …) 的拒绝；null = 可提交或无权限（403 不给原因）。
//   block_code = 稳定拒绝原因码（rules.js package_version_submit 各分支；提交端点的 409 回包带同一个字段，与本对象逐字段一致）；项目只读给 PROJECT_READONLY。
//   「可发起」标志不放在本对象里（对象存在即被挡）：内容包详情 GET 的 can_submit / actions.submit、立项通知 GET 与立项卡的 can_submit 是同一判定。
function submitBlockOfTarget(access, target) {
  const v = rules.checkOp('package_version_submit', access, access.project, target);
  return v && v.status !== 403 ? {
    code: v.code, block_code: v.block_code || (v.code === 'SYSBUILD_PROJECT_READONLY' ? 'PROJECT_READONLY' : 'UNKNOWN'),
    message: v.message, ...(v.field ? { field: v.field } : {}),
    ...(v.pending_work ? { pending_work: v.pending_work } : {}),
  } : null;
}

// 项目当前最新的合格书面立项依据（立项通知读写两端、立项卡、发起预估共用，FB-1e 从 initiation-notify.js 提到这里）：
//   立项节点（未取消）下 initiation-basis 材料的版本按版本号倒序，第一个仍合格（有附件且未删除 / 未遮蔽 / 未缺失）的版本；allVersionIds = 该材料的全部版本编号（含已不合格的旧版）。
async function latestQualifiedInitiationBasis(q, projectId) {
  const node = await q.get(
    "SELECT id, status FROM sysbuild_nodes WHERE project_id = ? AND batch_id IS NULL AND template_key = 'p_initiation' LIMIT 1",
    [projectId]
  );
  if (!node || node.status === 'cancelled') return { node: node || null, material: null, version: null, allVersionIds: [] };
  const mat = await q.get("SELECT id, name FROM sysbuild_materials WHERE node_id = ? AND material_key = 'initiation-basis' LIMIT 1", [node.id]);
  if (!mat) return { node, material: null, version: null, allVersionIds: [] };
  const versions = await q.all('SELECT id, version_no, body, created_at FROM sysbuild_material_versions WHERE material_id = ? ORDER BY version_no DESC', [mat.id]);
  const allVersionIds = versions.map((v) => v.id);
  for (const v of versions) {
    const [selected] = await materialsCore.selectedMaterials(q, projectId, { material_version_ids: [v.id] }, { usable: false });
    if (materialsCore.isQualifiedVersion(selected)) return { node, material: mat, version: v, allVersionIds };
  }
  return { node, material: mat, version: null, allVersionIds };
}

const DEFAULT_INITIATION_TEXT = '已上传书面立项依据，现发起立项确认并同步通知项目相关人员。';

// 立项通知「自动发起」的来源版本（FB-2g G1，313 H1）：有草稿取草稿，没有草稿取最新一版（versions[0]，写端点据此建新草稿），一个版本都没有 = null。
//   来源判定只有这一处：initiationAutoSnapshot（构造将要提交的快照）、立项通知读接口的 auto_source、写端点的 expected_source_* 比对都调它；versions 按 version_no、id 倒序。
function initiationAutoSource(versions) {
  return versions.find((v) => v.status === 'draft') || versions[0] || null;
}

// 立项通知「自动发起」时将要提交的快照（FB-1e M-1，预筛 M-1）：立项通知写端点（initiation-notify.js 建 / 改草稿）与发起预估（下面 initiationScopeRejection）共用这一个构造，
//   不再各自拼一份。versions = 立项包全部版本（version_no、id 倒序；至少含 status / snapshot_json），basis = latestQualifiedInitiationBasis 的结果。
//   规则：有草稿取草稿的快照；没有草稿取最新一版（versions[0]，写端点据此建新草稿）的快照；去掉「无书面依据理由」；去掉旧的立项依据材料版本，加入最新合格依据；正文按 givenText → 原正文 → 依据正文 → 项目目标 → 缺省文案。
//   opts = { givenText, goal }（只写端点需要正文，预估只看材料引用，不传）。
function initiationAutoSnapshot(versions, basis, opts) {
  const o = opts || {};
  const source = initiationAutoSource(versions);
  const snap = source ? materialsCore.snapshotObject(source.snapshot_json) : {};
  delete snap.no_written_basis_reason;
  const oldBasisIds = new Set((basis.allVersionIds || []).map(Number));
  const kept = (Array.isArray(snap.material_version_ids) ? snap.material_version_ids : [])
    .map(Number)
    .filter((id) => Number.isSafeInteger(id) && id > 0 && !oldBasisIds.has(id));
  if (basis.version) kept.push(basis.version.id);
  snap.material_version_ids = Array.from(new Set(kept));
  const existingText = typeof snap.text === 'string' ? snap.text.trim() : '';
  const basisText = basis.version && typeof basis.version.body === 'string' ? basis.version.body.trim() : '';
  const goalText = typeof o.goal === 'string' ? o.goal.trim() : '';
  snap.text = o.givenText || existingText || basisText || goalText || DEFAULT_INITIATION_TEXT;
  return snap;
}

// 立项确认「会被什么挡住」的预估（B32）：立项卡与立项通知 GET 共用。立项通知入口发起时会重写草稿（选入最新合格依据、正文取缺省值）再提交，所以预估按将要自动提交的那份快照判（见下），
//   即按「会自动提交的那份草稿」判：依据以 hasBasis 为准、正文视为齐全，核确认人齐全、权限与项目状态（同一个 rules.package_version_submit）。返回 null = 不被挡（或无权限，403 不给原因）。
//   FB-1d M2（305）：发起会保留草稿里的材料引用，其中若有已删除材料卡片的版本，实际送审会被 B20 拒绝，预估同一个判定，给出同一个 scopeRejection（block_code SCOPE_REJECTED）。
//   FB-1e M-1：预估的材料来源 = initiationAutoSnapshot（与写端点同一个构造；没有草稿时取最新一版的快照，撤回后的 v1 里的引用同样要核），
//   取数 = submission-scope.readSubmissionMaterials（usable: true，已遮蔽 / 已删除附件的拒绝、已删除自建卡拒绝都与实际送审同一份代码）。
//   FB-1f L2（307）：依据对象 basis 由调用方读出后传入（立项通知 GET 用同一个对象推导 hasBasis 与这里的自动提交快照；立项卡入口读一次后传入），预估里不再查第二次，
//   同一响应里的依据状态与材料检查不会基于两次读取。
//   FB-1f L1（307）：预估只核材料引用（readSubmissionMaterials），不读内容包版本自身的附件——立项包草稿直属附件生产环境没有写入口（305 M5），
//   送审那一步在这条路径上读不到内容包自身附件，只可能抛 500 内部错误（上面 catch 归一为内部错误）、不产生业务拒绝，所以预估不需要复核它。
async function initiationScopeRejection(q, projectId, basis) {
  try {
    const versions = await q.all(
      `SELECT v.id AS id, v.version_no AS version_no, v.status AS status, v.snapshot_json AS snapshot_json
         FROM sysbuild_package_versions v JOIN sysbuild_packages p ON p.id = v.package_id
        WHERE p.project_id = ? AND p.batch_id IS NULL AND p.type = 'initiation' ORDER BY v.version_no DESC, v.id DESC`,
      [projectId]
    );
    const snap = initiationAutoSnapshot(versions, basis);
    await readSubmissionMaterials(q, projectId, snap);
    return undefined;
  } catch (error) {
    // 与 versionFactsOf 同一个归一：业务拒绝（400 / 409）原样给出，其余记内部错误（读接口不因预估失败而 500）
    const exposed = error && (error.code === 'SYSBUILD_INTERNAL' || ([400, 409].includes(error.status) && typeof error.code === 'string' && error.code.startsWith('SYSBUILD_')));
    return exposed ? { status: error.status, code: error.code, message: error.message, field: error.field } : { status: 500, code: 'SYSBUILD_INTERNAL', message: '内部错误' };
  }
}
// FB-2e B3：只收依据对象，「有无依据」在这里由 basis.version 派生；basis 缺失直接抛错，不静默当成「没有依据」。
async function initiationSubmitBlock(q, access, projectId, basis) {
  if (!basis || typeof basis !== 'object') throw new Error('initiationSubmitBlock 需要依据对象（latestQualifiedInitiationBasis 的返回值）');
  const hasBasis = !!basis.version;
  return submitBlockOfTarget(access, {
    versionStatus: 'draft', packageType: 'initiation', batchStatus: undefined, parentSuperseded: false,
    confirmersMissing: await confirmCore.confirmersMissing(q, projectId, 'initiation'),
    initiationBasis: hasBasis ? 'ok' : 'missing', hasConfirmationText: true,
    scopeRejection: await initiationScopeRejection(q, projectId, basis),
  });
}

// form 与 parent_overall_version_id 按项目现状计算（建草稿版本与提交确认时的重算共用这一个函数，修订批二 LOW-4）：
//   form：只在总体规划包的版本上填写——使用现行合并形态 overall_batch_req；
//   parent：批次包（挂批次的包）= 当前生效的总体规划版本（没有则空）；总体规划包与其余包为空。
//   草稿所基于的总体规划被替代时，由提交规则按包类型决定是拒绝，还是重新读取现行规划。
async function computeFormAndParent(q, pkg) {
  const form = pkg.type === 'overall' ? 'overall_batch_req' : null;
  //   C6a：批次包（挂批次）与结项包都「只引用验收 / 结项时的现行版本」（§2.2 不变量 2、§4.3），parent 取当前生效的总体规划版本，建草稿与提交时都按现行版本重写。
  //   「引用的是现行版本」这件事由三处共同成立，缺一不可：① 本函数让建草稿与提交时的 parent = 当时的现行规划版本（草稿期间换版不拒绝，rules.package_version_submit 的 parentSuperseded 豁免）；
  //   ② 生效之后总体规划换版时（C5 后没有生产入口，只剩夹具造数据），parent 就不再是现行版本——上线前置 ACCEPT_STALE（golive-core.goliveBlockersOf）与 p_closing 收口前置 CLOSING_STALE（plan.closeBlockers，
  //   事实 entries-core.closingFactsOf.closingStale）把这种过期的生效包挡在上线 / 结项之外（P168）；③ 重新确认的出路：已有生效版本的验收包 / 结项包可以建新草稿（rules.package_version_create 只拦
  //   总体规划包）、提交（parent 重写成现行）、确认生效（旧生效版本被替代）；待确认的规划类包期间不能上线（PLAN_PENDING）、有待确认内容包不能结项（PACKAGE_PENDING，P164）。
  let parentId = null;
  if (pkg.batch_id !== null || pkg.type === 'closing') parentId = await effectiveOverallVersionId(q, pkg.project_id);
  return { form, parent: parentId };
}

// 提交确认用的「形态重算与回写」（P32，C4b Q-S2 预筛 LOW-3 从 confirm.js 抽出）：
//   按提交时的项目现状重算 form / parent_overall_version_id（computeFormAndParent）；与草稿存的值不同则在 status = 'draft' 条件下回写（条件更新，影响行数 0 → 409）。
//   返回 { calc, changed }：changed 只含发生变化的项（form_from / form_to / parent_from / parent_to），提交事件的 payload 同名记录。
async function rewriteFormAndParent(q, pkg, ver) {
  const calc = await computeFormAndParent(q, pkg);
  const changed = {};
  if (ver.form !== calc.form || ver.parent_overall_version_id !== calc.parent) {
    const wb = await q.run(
      "UPDATE sysbuild_package_versions SET form = ?, parent_overall_version_id = ?, updated_at = datetime('now','localtime') WHERE id = ? AND status = 'draft'",
      [calc.form, calc.parent, ver.id]
    );
    if (wb.changes === 0) throw stateError('版本状态已变化，请刷新后重试');
    if (ver.form !== calc.form) { changed.form_from = ver.form; changed.form_to = calc.form; }
    if (ver.parent_overall_version_id !== calc.parent) { changed.parent_from = ver.parent_overall_version_id; changed.parent_to = calc.parent; }
  }
  return { calc, changed };
}

function createPackageRoutes(ctx) {
  for (const k of ['db', 'logger']) {
    if (ctx[k] === undefined) throw new Error('routes/sysbuild/packages 缺参数: ' + k);
  }
  if (!(Array.isArray(ctx.readonlyIds) || ctx.readonlyIds instanceof Set)) {
    throw new Error('routes/sysbuild/packages 参数 readonlyIds 必须是数组或 Set');
  }
  if (!(Array.isArray(ctx.writeRoles) || ctx.writeRoles instanceof Set)) {
    throw new Error('routes/sysbuild/packages 参数 writeRoles 必须是数组或 Set');
  }
  const { db, logger } = ctx;
  const router = express.Router();
  const accessOpts = () => ({ readonlyIds: ctx.readonlyIds, writeRoles: ctx.writeRoles });

  function sendError(res, err) {
    if (res.headersSent) return;
    const isBiz = !!(err && typeof err.status === 'number' && typeof err.code === 'string' && err.code.startsWith('SYSBUILD_'));
    if (isBiz && err.status < 500) {
      const body = { code: err.code, message: err.message };
      if (err.field) body.field = err.field;
      return res.status(err.status).json(body);
    }
    const cause = err && (err.cause || err);
    logger.error(`[sysbuild] 内容包接口内部错误: ${(cause && cause.message) || String(err)}`);
    if (isBiz) return res.status(err.status).json({ code: err.code, message: err.message });
    return res.status(500).json({ code: 'SYSBUILD_INTERNAL', message: '内部错误' });
  }
  const handle = (fn) => (req, res) => { Promise.resolve().then(() => fn(req, res)).catch((e) => sendError(res, e)); };
  // snapshot_json 上限 64KB，解析器上限放到 256kb，超限由本文件的字段级校验给出带 field 的 400。
  const parseJsonBody = (req, res, next) => express.json({ limit: '256kb' })(req, res, (err) => (
    err ? sendError(res, invalid('请求体不是合法的 JSON')) : next()
  ));
  const emit = (q, user, projectId, objectType, objectId, eventType, payload) => writeEvent(q, {
    projectId, objectType, objectId, eventType, payload, operatorId: Number(user.id), operatorName: operatorNameOf(user),
  });
  function readIdParam(raw, field, label) {
    const id = rules.parseId(raw);
    if (!id) throw invalid(`${label}不合法`, field);
    return id;
  }

  // ── 加载 ───────────────────────────────────────────────────────────────────────────────
  async function loadPackageCtx(q, pkid, user) {
    const pkg = await q.get('SELECT id, project_id, batch_id, type FROM sysbuild_packages WHERE id = ?', [pkid]);
    if (!pkg) throw rules.notFound();
    const access = await rules.loadProjectAccess(q, pkg.project_id, user, accessOpts());
    rules.assertVisible(access);
    return { pkg, access, batchStatus: await batchStatusOf(q, pkg) };
  }
  // 批次包（batch_id 非空）所在批次的状态；项目级包没有批次，返回 undefined（D2：批次已转出 / 被替代时批次包的写动作一律拒绝）。
  async function batchStatusOf(q, pkg) {
    if (pkg.batch_id === null) return undefined;
    const b = await q.get('SELECT status FROM sysbuild_batches WHERE id = ?', [pkg.batch_id]);
    return b ? b.status : undefined;
  }
  async function loadVersionCtx(q, vid, user) {
    const ver = await q.get(
      'SELECT id, package_id, version_no, parent_overall_version_id, form, status, effective_at, snapshot_json, created_by, created_at, updated_at FROM sysbuild_package_versions WHERE id = ?',
      [vid]
    );
    if (!ver) throw rules.notFound();
    const { pkg, access, batchStatus } = await loadPackageCtx(q, ver.package_id, user);
    return { ver, pkg, access, batchStatus };
  }
  const listVersions = (q, pkid) => q.all('SELECT id, version_no, status FROM sysbuild_package_versions WHERE package_id = ? ORDER BY version_no, id', [pkid]);

  // target 构造（读写两端同一份）。versionTarget / newVersionTarget 在模块级定义并导出（C4a 预筛 L4：confirm.js 的提交 / 撤回与本文件的版本详情 actions 共用同一份）。
  function versionActions(access, ver, pkg, versions, batchStatus, facts) {
    const t = versionTarget(ver, pkg, batchStatus, facts);
    return {
      edit: rules.opAllowed('package_version_edit', access, access.project, t),
      // C4a：提交确认 / 撤回提交（与 confirm.js 的执行端点同一个动作判定与 target 构造；submit 的项目级事实 facts 由 versionFactsOf 取，读写两端同源）。
      //   submit 标志承诺：权限、对象状态、立项前置、确认人齐全。
      //   放在 new_version 之前：C3b 变异的锚点要求 new_version 是对象里的最后一项。
      submit: rules.opAllowed('package_version_submit', access, access.project, t),
      withdraw: rules.opAllowed('package_version_withdraw', access, access.project, t),
      // C4c：导出需求确认单（读动作，可见且版本已提交过即可；与 confirmation-sheet.js 的执行端点调用同一个判定 rules.canExportConfirmationSheet）。
      export_sheet: rules.canExportConfirmationSheet(access, ver),
      new_version: rules.opAllowed('package_version_create', access, access.project, newVersionTarget(versions, pkg, batchStatus)),
    };
  }
  // 55 号 D1（用户 2026-11-16 定 A）：草稿不能提交时的原因，与 actions.submit 同一个判定（opAllowed = checkOp 为 null）、同一个 target 构造。
  //   只对草稿给；无权限（403）不给原因，交由按钮不显示即可；其余拒绝原样给出 code 与文案，前端只展示、不据此另判。
  function submitBlockOf(access, ver, pkg, batchStatus, facts) {
    if (ver.status !== 'draft') return null;
    return submitBlockOfTarget(access, versionTarget(ver, pkg, batchStatus, facts));
  }
  function parseSnapshot(text) {
    try { return JSON.parse(text); } catch (_) { return {}; }
  }
  // 建包的「同类型包是否已存在」预查（写端点与读接口的 create_package_types 共用）。批次类型只在批次确属本项目时才查（batch 非空），
  //   否则对别项目的批次号会泄露「那个批次有没有验收包」（预筛 LOW-2）；batch 为空时端点后面会报 400。
  async function packageExists(q, pid, type, batchId, batch) {
    if (type === 'batch_accept') {
      return !!(batch && await q.get('SELECT id FROM sysbuild_packages WHERE batch_id = ? AND type = ?', [batchId, type]));
    }
    return !!(await q.get('SELECT id FROM sysbuild_packages WHERE project_id = ? AND type = ?', [pid, type]));
  }
  // 递归检查 snapshot（预筛 LOW-1）：嵌套深度上限 SNAPSHOT_MAX_DEPTH（过深的结构交给数据库会以 500 暴露）；字符串值与对象键名拒收 C0 控制字符
  //   （保留 \n \r \t，与 rules.hasControlChar 同一判定，同自由文本入参一致）。违反 → 400 field snapshot_json。
  //   18 号 L-1：数字必须是有限数（1e400 解析成 Infinity，JSON.stringify 会把它静默改成 null，保存的内容就不是请求的内容）。
  function checkSnapshotValue(v, depth) {
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) throw invalid('snapshot_json 的数字必须是有限数', 'snapshot_json');
      return;
    }
    if (typeof v === 'string') {
      if (rules.hasControlChar(v)) throw invalid('snapshot_json 的文本不能包含控制字符', 'snapshot_json');
      return;
    }
    if (v === null || typeof v !== 'object') return;
    if (depth > SNAPSHOT_MAX_DEPTH) throw invalid(`snapshot_json 嵌套不能超过 ${SNAPSHOT_MAX_DEPTH} 层`, 'snapshot_json');
    if (Array.isArray(v)) {
      for (const x of v) checkSnapshotValue(x, depth + 1);
      return;
    }
    for (const k of Object.keys(v)) {
      if (rules.hasControlChar(k)) throw invalid('snapshot_json 的键名不能包含控制字符', 'snapshot_json');
      checkSnapshotValue(v[k], depth + 1);
    }
  }

  // ── POST /sysbuild/projects/:id/packages：建包 ─────────────────────────────────────────────────
  router.post('/sysbuild/projects/:id/packages', parseJsonBody, handle(async (req, res) => {
    const pid = readIdParam(req.params.id, 'id', '项目编号');
    const body = bodyOf(req);
    onlyKeys(body, ['type', 'batch_id']);
    // C5（R10）：类型校验按最终取值清单，位置在批次校验、可见性与权限之前；读接口 create_package_types 同读 PACKAGE_TYPES_FINAL。
    if (typeof body.type !== 'string' || !rules.PACKAGE_TYPES_FINAL.includes(body.type)) {
      throw invalid(`type 必须是 ${rules.PACKAGE_TYPES_FINAL.join(' / ')} 之一`, 'type');
    }
    const type = body.type;
    const needsBatch = type === 'batch_accept';
    const givenBatch = body.batch_id !== undefined && body.batch_id !== null;
    let batchId = null;
    if (needsBatch) {
      if (!givenBatch) throw invalid('该类型的内容包必须指定批次', 'batch_id');
      batchId = readIdParam(body.batch_id, 'batch_id', '批次编号');
    } else if (givenBatch) {
      throw invalid('该类型的内容包不挂批次', 'batch_id');
    }
    const user = req.user;
    const out = await db.withWriteTxn(async (q) => {
      const access = await rules.loadProjectAccess(q, pid, user, accessOpts());
      rules.assertVisible(access);
      const batch = batchId === null ? null : await q.get('SELECT id, status FROM sysbuild_batches WHERE id = ? AND project_id = ?', [batchId, pid]);
      const exists = await packageExists(q, pid, type, batchId, batch);
      rules.assertOp('package_create', access, access.project, { type, exists, batchStatus: batch ? batch.status : undefined });
      if (needsBatch && !batch) throw invalid('批次不存在或不属于本项目', 'batch_id');
      const ins = await q.run('INSERT INTO sysbuild_packages (project_id, batch_id, type, created_by) VALUES (?, ?, ?, ?)', [pid, batchId, type, Number(user.id)]);
      await emit(q, user, pid, 'package', ins.lastID, 'package_created', { type, batch_id: batchId });
      return { package: { id: ins.lastID, project_id: pid, batch_id: batchId, type } };
    });
    res.status(201).json(out);
  }));

  // ── POST /sysbuild/packages/:pkid/versions：新建草稿版本 ──────────────────────────────────────────
  router.post('/sysbuild/packages/:pkid/versions', parseJsonBody, handle(async (req, res) => {
    const pkid = readIdParam(req.params.pkid, 'pkid', '内容包编号');
    onlyKeys(bodyOf(req), []);
    const user = req.user;
    const uid = Number(user.id);
    const out = await db.withWriteTxn(async (q) => {
      const { pkg, access, batchStatus } = await loadPackageCtx(q, pkid, user);
      const versions = await listVersions(q, pkid);
      rules.assertOp('package_version_create', access, access.project, newVersionTarget(versions, pkg, batchStatus));
      // form 与 parent_overall_version_id：与提交确认时的重算同一个函数（computeFormAndParent，修订批二 LOW-4）。
      const { form, parent: parentId } = await computeFormAndParent(q, pkg);
      const prev = versions.length > 0 ? versions[versions.length - 1] : null;
      const versionNo = prev ? prev.version_no + 1 : 1;
      // 新草稿的 snapshot_json 继承上一版本；没有上一版本则为空对象。
      let prevSnapshot = prev ? (await q.get('SELECT snapshot_json FROM sysbuild_package_versions WHERE id = ?', [prev.id])).snapshot_json : '{}';
      await materialsCore.selectedMaterials(q, pkg.project_id, prevSnapshot, { usable: false });
      if (pkg.type === 'initiation') {
        const snapshot = materialsCore.snapshotObject(prevSnapshot);
        delete snapshot.no_written_basis_reason;
        prevSnapshot = JSON.stringify(snapshot);
      }
      const ins = await q.run(
        "INSERT INTO sysbuild_package_versions (package_id, version_no, parent_overall_version_id, form, status, snapshot_json, created_by) VALUES (?, ?, ?, ?, 'draft', ?, ?)",
        [pkid, versionNo, parentId, form, prevSnapshot, uid]
      );
      await emit(q, user, pkg.project_id, 'package_version', ins.lastID, 'package_version_created', {
        package_id: pkid, version_no: versionNo, form, parent_overall_version_id: parentId,
      });
      // FB-2g G7（314 H1）：回包带这次插入的快照文本的修订标识（与随后读接口对同一行算出的 draftRevision 相同），前端以它为「建后首次读取」的基准
      return { version: { id: ins.lastID, package_id: pkid, version_no: versionNo, status: 'draft', form, parent_overall_version_id: parentId, revision: draftRevision(prevSnapshot) } };
    });
    res.status(201).json(out);
  }));

  // ── PATCH /sysbuild/package-versions/:vid：编辑草稿 snapshot_json ───────────────────────────────────
  router.patch('/sysbuild/package-versions/:vid', parseJsonBody, handle(async (req, res) => {
    const vid = readIdParam(req.params.vid, 'vid', '版本编号');
    const body = bodyOf(req);
    onlyKeys(body, ['snapshot_json', 'expected_revision']);
    // B31（302 H1）：可带 expected_revision（页面上看到的草稿修订标识 = 草稿内容摘要 draftRevision，取自读接口 version.revision / 上一次保存的响应），事务内核对，期间被他人保存过 → 409。
    //   不用 updated_at：它只到秒，同一秒内两次保存分不出来；摘要随内容变化。
    //   FB-2z-s4a（347 H1，用户 12-07 裁定「内容交给别人确认的写入必须绑定页面所见版本」）：expected_revision 必带，缺 → 400（带字段名）；不符 → 409（下面事务内）。
    if (!Object.hasOwn(body, 'expected_revision')) throw invalid('缺少 expected_revision（页面所见的草稿修订标识）', 'expected_revision');
    if (typeof body.expected_revision !== 'string' || !body.expected_revision) throw invalid('expected_revision 须是草稿的修订标识文本', 'expected_revision');
    const expectedRevision = body.expected_revision;
    const snap = body.snapshot_json;
    if (snap === null || typeof snap !== 'object' || Array.isArray(snap)) throw invalid('snapshot_json 必须是 JSON 对象', 'snapshot_json');
    checkSnapshotValue(snap, 1);
    const text = JSON.stringify(snap);
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes > SNAPSHOT_MAX_BYTES) throw invalid(`snapshot_json 序列化后不能超过 ${SNAPSHOT_MAX_BYTES / 1024}KB`, 'snapshot_json');
    const user = req.user;
    const out = await db.withWriteTxn(async (q) => {
      const { ver, pkg, access, batchStatus } = await loadVersionCtx(q, vid, user);
      rules.assertOp('package_version_edit', access, access.project, versionTarget(ver, pkg, batchStatus));
      if (expectedRevision !== draftRevision(ver.snapshot_json)) {
        throw makeError(409, 'SYSBUILD_VERSION_CHANGED', '草稿已被他人修改，请刷新后核对最新内容再保存');
      }
      // L2 initiation: disallow no_written_basis_reason; initiation requires a written basis attachment.
      if (pkg.type === 'initiation' && Object.hasOwn(snap, 'no_written_basis_reason')) throw invalid('立项必须提供书面立项依据，不支持无书面依据声明', 'snapshot_json.no_written_basis_reason');
      await materialsCore.selectedMaterials(q, pkg.project_id, snap, { usable: true });
      // 条件更新（schema.CONDITIONAL_UPDATES）：WHERE 带 status = 'draft'，影响行数 0 → 409。
      const r = await q.run("UPDATE sysbuild_package_versions SET snapshot_json = ?, updated_at = datetime('now','localtime') WHERE id = ? AND status = 'draft'", [text, vid]);
      if (r.changes === 0) throw stateError('版本状态已变化，请刷新后重试');
      await emit(q, user, pkg.project_id, 'package_version', vid, 'package_version_edited', { package_id: pkg.id, version_no: ver.version_no, bytes });
      const saved = await q.get('SELECT snapshot_json FROM sysbuild_package_versions WHERE id = ?', [vid]);
      return { version: { id: vid, status: 'draft', snapshot_json: snap, revision: draftRevision(saved ? saved.snapshot_json : text) } };
    });
    res.json(out);
  }));

  // ── GET /sysbuild/projects/:id/packages ────────────────────────────────────────────────────────
  async function versionConfirmers(q, projectId, versionId) {
    const rows = await q.all(
      `SELECT m.user_id AS required_user_id,
              COALESCE(ru.display_name, ru.username) AS required_name,
              c.method AS method,
              c.actor_user_id AS actor_user_id,
              COALESCE(au.display_name, au.username) AS actor_name
         FROM sysbuild_confirm_tasks t
         JOIN sysbuild_confirm_task_revisions r ON r.task_id = t.id AND r.status = 'confirmed'
          AND r.rev_no = (SELECT MAX(r2.rev_no) FROM sysbuild_confirm_task_revisions r2 WHERE r2.task_id = t.id)
         LEFT JOIN sysbuild_members m ON m.id = r.required_member_id
         LEFT JOIN users ru ON ru.id = m.user_id
         LEFT JOIN sysbuild_confirmations c ON c.task_revision_id = r.id AND c.decision = 'confirm'
         LEFT JOIN users au ON au.id = c.actor_user_id
        WHERE t.project_id = ? AND t.object_type = 'package_version' AND t.object_version_id = ? AND t.purpose = 'package_confirm'
        ORDER BY t.id, c.id`,
      [projectId, versionId]
    );
    return rows.map((row) => {
      const byProxy = row.method === 'platform' && row.actor_user_id !== null && row.required_user_id !== null
        && Number(row.actor_user_id) !== Number(row.required_user_id);
      return {
        name: row.required_name || row.actor_name || null,
        actor_name: row.actor_name || null,
        by_admin_proxy: byProxy,
      };
    }).filter((item) => item.name);
  }
  async function versionTasksSummary(q, projectId, versionId, user, access, objectStatus) {
    const rows = await q.all(
      `SELECT t.id AS task_id,
              t.party_id AS party_id,
              p.name AS party_name,
              p.side AS party_side,
              r.id AS revision_id,
              r.rev_no AS rev_no,
              r.status AS status,
              r.created_at AS rev_created_at,
              r.required_member_id AS required_member_id,
              r.basis_appointment_id AS basis_appointment_id,
              r.basis_delegation_id AS basis_delegation_id,
              m.user_id AS required_user_id,
              COALESCE(ru.display_name, ru.username) AS required_name,
              c.decision AS decision,
              c.method AS method,
              c.actor_user_id AS actor_user_id,
              COALESCE(au.display_name, au.username) AS actor_name,
              c.reason AS reason,
              c.created_at AS decided_at
         FROM sysbuild_confirm_tasks t
         JOIN sysbuild_confirm_task_revisions r ON r.task_id = t.id
          AND r.rev_no = (SELECT MAX(r2.rev_no) FROM sysbuild_confirm_task_revisions r2 WHERE r2.task_id = t.id)
         LEFT JOIN sysbuild_parties p ON p.id = t.party_id
         LEFT JOIN sysbuild_members m ON m.id = r.required_member_id
         LEFT JOIN users ru ON ru.id = m.user_id
         LEFT JOIN sysbuild_confirmations c ON c.id = (
           SELECT MAX(c2.id) FROM sysbuild_confirmations c2 WHERE c2.task_revision_id = r.id
         )
         LEFT JOIN users au ON au.id = c.actor_user_id
        WHERE t.project_id = ? AND t.object_type = 'package_version' AND t.object_version_id = ? AND t.purpose = 'package_confirm'
        ORDER BY t.id`,
      [projectId, versionId]
    );
    const uid = Number(user && user.id);
    const out = [];
    for (const row of rows) {
      const isRequired = row.required_user_id !== null && Number(row.required_user_id) === uid;
      const byProxy = row.method === 'platform' && row.actor_user_id !== null && row.required_user_id !== null
        && Number(row.actor_user_id) !== Number(row.required_user_id);
      // B19（S3a-2 预筛 MED-3）：can_decide = rules.opAllowed('confirm_decide')，target 与 confirm.js decideTarget 同源（isRequired / 当前修订 / 对象版本待确认 / 失去资格原因）；
      //   只读的必需确认人本人为 true（方案 §5.1），平台管理员代办分支由规则自带只读否决。资格检查只对待确认修订做（与 decideTarget 同一条件）。
      const loss = row.status === 'pending' ? await confirmCore.qualificationLoss(q, row) : null;
      const canDecide = rules.opAllowed('confirm_decide', access, access.project, {
        isRequired, currentRevisionId: row.revision_id, revisionStatus: row.status, objectVersionId: versionId, objectPending: objectStatus === 'pending', qualificationLoss: loss,
      });
      out.push({
        task_id: row.task_id,
        revision_id: row.revision_id,
        rev_no: row.rev_no,
        created_at: row.rev_created_at || null,
        party_id: row.party_id,
        party_name: row.party_name || null,
        party_side: row.party_side || null,
        required_name: row.required_name || null,
        status: row.status,
        decision: row.decision || null,
        reason: row.reason || null,
        decided_at: row.decided_at || null,
        actor_name: row.actor_name || null,
        by_admin_proxy: byProxy,
        can_decide: canDecide,
        decide_mode: canDecide ? (isRequired ? 'self' : 'admin') : null,
      });
    }
    return out;
  }
  async function versionPendingConfirmers(q, projectId, versionId) {
    const rows = await q.all(
      `SELECT COALESCE(ru.display_name, ru.username) AS required_name
         FROM sysbuild_confirm_tasks t
         JOIN sysbuild_confirm_task_revisions r ON r.task_id = t.id AND r.status = 'pending'
          AND r.rev_no = (SELECT MAX(r2.rev_no) FROM sysbuild_confirm_task_revisions r2 WHERE r2.task_id = t.id)
         LEFT JOIN sysbuild_members m ON m.id = r.required_member_id
         LEFT JOIN users ru ON ru.id = m.user_id
        WHERE t.project_id = ? AND t.object_type = 'package_version' AND t.object_version_id = ? AND t.purpose = 'package_confirm'
        ORDER BY t.id`,
      [projectId, versionId]
    );
    return rows.map((row) => row.required_name).filter(Boolean);
  }
  async function versionDocuments(q, project, pkg, ver) {
    const snap = parseSnapshot(ver.snapshot_json);
    const documents = [];
    let selected = [];
    if (Array.isArray(snap.material_version_ids) && snap.material_version_ids.length > 0) {
      try {
        selected = await materialsCore.selectedMaterials(q, project.id, snap, { usable: false });
      } catch (_) {
        selected = [];
      }
    }
    for (const m of selected) {
      if (Array.isArray(m.attachments) && m.attachments.length > 0) {
        for (const att of m.attachments) {
          documents.push({
            kind: 'attachment',
            attachment_id: att.attachment_id,
            material_name: m.name,
            name: att.masked ? null : att.name,
            size: att.size ?? null,
            mime_type: att.mime_type || null,
            is_image: !!att.is_image,
            masked: !!att.masked,
            deleted: !!att.deleted,
            missing: att.missing === true, // B30（300 M5）：沿用附件公开视图的缺失标志（文件记录找不到），前端据此显示「附件缺失」而不是普通附件
          });
        }
      } else {
        documents.push({
          kind: 'material',
          material_name: m.name,
          name: m.name,
          masked: false,
          deleted: false,
          missing: false,
        });
      }
    }
    let noWrittenBasis = false;
    let noWrittenBasisReason = null;
    if (pkg.type === 'initiation' && documents.length === 0) {
      if (typeof snap.no_written_basis_reason === 'string' && snap.no_written_basis_reason.trim()) {
        noWrittenBasis = true;
        noWrittenBasisReason = snap.no_written_basis_reason.trim();
      } else if (ver.status === 'draft') {
        const basis = await cards.submissionBasis(q, pkg, project.build_type, []);
        if (basis && basis.declaration) {
          noWrittenBasis = true;
          noWrittenBasisReason = basis.declaration.reason || null;
        }
      }
    }
    let textSummary = null;
    let textPreview = null;
    if (typeof snap.text === 'string') {
      const compact = snap.text.replace(/\s+/g, ' ').trim();
      if (compact) {
        const chars = Array.from(compact);
        textSummary = chars.length > 36 ? `${chars.slice(0, 36).join('')}…` : compact;
        textPreview = chars.length > 240 ? `${chars.slice(0, 240).join('')}…` : compact;
      }
    }
    return {
      documents,
      no_written_basis: noWrittenBasis,
      no_written_basis_reason: noWrittenBasisReason,
      text_summary: textSummary,
      text_preview: textPreview,
    };
  }
  async function versionLifecycleMeta(q, projectId, versionId, status) {
    if (status === 'draft') {
      return { submitted_at: null, submitted_by: null, withdrawn_at: null, withdrawn_by: null, withdrawn_reason: null };
    }
    const rows = await q.all(
      `SELECT event_type, operator_name, payload_json, created_at
         FROM sysbuild_events
        WHERE project_id = ? AND object_type = 'package_version' AND object_id = ?
          AND event_type IN ('package_version_submitted', 'package_version_withdrawn')
        ORDER BY id ASC`,
      [projectId, versionId]
    );
    let submittedAt = null;
    let submittedBy = null;
    let withdrawnAt = null;
    let withdrawnBy = null;
    let withdrawnReason = null;
    for (const row of rows) {
      if (row.event_type === 'package_version_submitted' && !submittedAt) {
        submittedAt = row.created_at || null;
        submittedBy = row.operator_name || null;
      } else if (row.event_type === 'package_version_withdrawn') {
        withdrawnAt = row.created_at || null;
        withdrawnBy = row.operator_name || null;
        let payload = {};
        try { payload = JSON.parse(row.payload_json || '{}') || {}; } catch (_) { payload = {}; }
        withdrawnReason = payload.reason || null;
      }
    }
    return {
      submitted_at: submittedAt,
      submitted_by: submittedBy,
      withdrawn_at: withdrawnAt,
      withdrawn_by: withdrawnBy,
      withdrawn_reason: withdrawnReason,
    };
  }
  router.get('/sysbuild/projects/:id/packages', handle(async (req, res) => {
    const pid = readIdParam(req.params.id, 'id', '项目编号');
    const out = await db.withRead(async (q) => {
      const access = await rules.loadProjectAccess(q, pid, req.user, accessOpts());
      rules.assertVisible(access);
      const pkgs = await q.all('SELECT id, project_id, batch_id, type FROM sysbuild_packages WHERE project_id = ? ORDER BY id', [pid]);
      const packages = [];
      for (const pkg of pkgs) {
        const vrows = await q.all('SELECT id, version_no, status, form, parent_overall_version_id, effective_at, created_at, updated_at, snapshot_json FROM sysbuild_package_versions WHERE package_id = ? ORDER BY version_no, id', [pkg.id]);
        const versions = [];
        for (const v of vrows) {
          const docInfo = await versionDocuments(q, access.project, pkg, v);
          const life = await versionLifecycleMeta(q, pid, v.id, v.status);
          const item = {
            id: v.id,
            version_no: v.version_no,
            status: v.status,
            form: v.form,
            parent_overall_version_id: v.parent_overall_version_id,
            effective_at: v.effective_at,
            created_at: v.created_at,
            revision: v.status === 'draft' ? draftRevision(v.snapshot_json) : null, // B31：草稿修订标识（保存 / 发起带回 expected_revision）
            ...life,
            ...docInfo,
          };
          if (v.status === 'effective' || v.effective_at !== null) {
            item.confirmers = await versionConfirmers(q, pid, v.id);
            item.tasks = await versionTasksSummary(q, pid, v.id, req.user, access, v.status);
          } else if (v.status === 'pending') {
            const confirmed = await versionConfirmers(q, pid, v.id);
            if (confirmed.length) item.confirmers = confirmed;
            item.pending_confirmers = await versionPendingConfirmers(q, pid, v.id);
            item.tasks = await versionTasksSummary(q, pid, v.id, req.user, access, v.status);
          }
          versions.push(item);
        }
        packages.push({
          id: pkg.id, batch_id: pkg.batch_id, type: pkg.type, versions,
          actions: { new_version: rules.opAllowed('package_version_create', access, access.project, newVersionTarget(vrows, pkg, await batchStatusOf(q, pkg))) },
        });
      }
      // D9：项目级 actions.create_package_types = 每个包类型各调一次 opAllowed('package_create')（与建包端点同一个 target 构造：exists 同一个预查）。
      //   C5 起最终清单里只有批次验收包是批次级类型（批次需求包不在清单内）：按本项目每个批次各算一次，任一批次可建即列入。
      const batches = await q.all('SELECT id, status FROM sysbuild_batches WHERE project_id = ? ORDER BY id', [pid]);
      const createTypes = [];
      for (const type of rules.PACKAGE_TYPES_FINAL) {
        let can = false;
        if (type === 'batch_accept') {
          for (const b of batches) {
            const exists = await packageExists(q, pid, type, b.id, b);
            if (rules.opAllowed('package_create', access, access.project, { type, exists, batchStatus: b.status })) can = true;
          }
        } else {
          const exists = await packageExists(q, pid, type, null, null);
          can = rules.opAllowed('package_create', access, access.project, { type, exists, batchStatus: undefined });
        }
        if (can) createTypes.push(type);
      }
      const overallVersionId = await effectiveOverallVersionId(q, pid);
      return { project_id: pid, overall_version_id: overallVersionId, packages, actions: { create_package_types: createTypes } };
    });
    res.json(out);
  }));

  // ── GET /sysbuild/package-versions/:vid ─────────────────────────────────────────────────────────
  router.get('/sysbuild/package-versions/:vid', handle(async (req, res) => {
    const vid = readIdParam(req.params.vid, 'vid', '版本编号');
    const out = await db.withRead(async (q) => {
      const { ver, pkg, access, batchStatus } = await loadVersionCtx(q, vid, req.user);
      const versions = await listVersions(q, pkg.id);
      const facts = await versionFactsOf(q, pkg, ver, access.project);
      return {
        package: { id: pkg.id, project_id: pkg.project_id, batch_id: pkg.batch_id, type: pkg.type },
        version: {
          id: ver.id, package_id: ver.package_id, version_no: ver.version_no, parent_overall_version_id: ver.parent_overall_version_id, form: ver.form,
          status: ver.status, effective_at: ver.effective_at, created_by: ver.created_by, created_at: ver.created_at, updated_at: ver.updated_at,
          revision: ver.status === 'draft' ? draftRevision(ver.snapshot_json) : null, // B31：草稿修订标识
        },
        snapshot_json: parseSnapshot(ver.snapshot_json),
        ...(pkg.type === 'overall' && ver.status === 'effective' && vid === await effectiveOverallVersionId(q,pkg.project_id)
          ? { scope_adjustments: await scopeAdjustments(q, pkg.project_id) } : {}),
        ...(pkg.type === 'initiation' && ver.status === 'draft' ? { basis_declaration: facts.basisDeclaration?.reason ?? null } : {}),
        materials: await materialsCore.selectedMaterials(q, pkg.project_id, ver.snapshot_json, { usable: false }),
        actions: versionActions(access, ver, pkg, versions, batchStatus, facts),
        submit_block: submitBlockOf(access, ver, pkg, batchStatus, facts),
        can_submit: ver.status === 'draft' && rules.opAllowed('package_version_submit', access, access.project, versionTarget(ver, pkg, batchStatus, facts)), // B32 可发起标志（= actions.submit，草稿才有意义）
      };
    });
    res.json(out);
  }));

  return { router };
}

module.exports = {
  createPackageRoutes, effectiveOverallVersionId, effectiveInitiationVersionId,
  versionTarget, newVersionTarget, submitBlockOfTarget, initiationSubmitBlock, latestQualifiedInitiationBasis, initiationAutoSnapshot, initiationAutoSource, draftRevision, versionFactsOf, computeFormAndParent, rewriteFormAndParent,
};

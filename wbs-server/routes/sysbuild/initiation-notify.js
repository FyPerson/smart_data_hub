'use strict';

const express = require('express');
const rules = require('./rules');
const { makeError } = require('./db');
const { writeEvent } = require('./events');
const materialsCore = require('./materials-core');
const notifyCore = require('./notify-core');
const { versionTarget, newVersionTarget, initiationSubmitBlock, latestQualifiedInitiationBasis, initiationAutoSnapshot, initiationAutoSource, draftRevision } = require('./packages'); // B13：自动建包 / 建草稿 / 改草稿与手动入口（packages.js）同一份 target 构造；B32：submit_block 同源；FB-1e M-1：最新合格依据与「将要提交的快照」也在 packages.js，预估与本文件写端点共用

const TEXT_MAX = 12000;

function operatorNameOf(user) {
  return (user && (user.display_name || user.username)) || ('user#' + (user && user.id));
}
const invalid = (message, field) => Object.assign(makeError(400, 'SYSBUILD_INVALID_INPUT', message), field ? { field } : {});
const stateError = (message) => makeError(409, 'SYSBUILD_STATE', message);

function readOptionalText(raw, field, max) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') throw invalid('说明文本必须是字符串', field);
  if (rules.hasControlChar(raw)) throw invalid('说明文本不能包含控制字符', field);
  const text = raw.trim();
  if (!text) return null;
  if (Array.from(text).length > max) throw invalid(`说明文本不能超过 ${max} 个字符`, field);
  return text;
}

function isSkippedIntent(intent) {
  return !!intent && intent.status === 'sent' && typeof intent.last_error === 'string' && intent.last_error.startsWith('无需发送：');
}

function createInitiationNotifyRoutes(ctx) {
  for (const k of ['db', 'logger', 'notifier', 'submitVersion', 'projectParties']) {
    if (ctx[k] === undefined) throw new Error('routes/sysbuild/initiation-notify 缺参数: ' + k);
  }
  if (!(Array.isArray(ctx.readonlyIds) || ctx.readonlyIds instanceof Set)) {
    throw new Error('routes/sysbuild/initiation-notify 参数 readonlyIds 必须是数组或 Set');
  }
  if (!(Array.isArray(ctx.writeRoles) || ctx.writeRoles instanceof Set)) {
    throw new Error('routes/sysbuild/initiation-notify 参数 writeRoles 必须是数组或 Set');
  }
  const { db, logger, notifier, submitVersion, projectParties } = ctx;
  const router = express.Router();
  const accessOpts = () => ({ readonlyIds: ctx.readonlyIds, writeRoles: ctx.writeRoles });

  function sendError(res, err) {
    if (res.headersSent) return;
    const isBiz = !!(err && typeof err.status === 'number' && typeof err.code === 'string' && err.code.startsWith('SYSBUILD_'));
    if (isBiz && err.status < 500) {
      const body = { code: err.code, message: err.message };
      if (err.field) body.field = err.field;
      // FB-1d M2：自动发起立项确认时下游提交被挡，原因码与待办字段原样透传（与 confirm.js 提交端点同一套序列化，读接口 submit_block.block_code 同源）
      if (err.pending_work) body.pending_work = err.pending_work;
      if (err.block_code) body.block_code = err.block_code;
      return res.status(err.status).json(body);
    }
    const cause = err && (err.cause || err);
    logger.error(`[sysbuild] 立项通知接口内部错误: ${(cause && cause.message) || String(err)}`);
    if (isBiz) return res.status(err.status).json({ code: err.code, message: err.message });
    return res.status(500).json({ code: 'SYSBUILD_INTERNAL', message: '内部错误' });
  }
  const handle = (fn) => (req, res) => { Promise.resolve().then(() => fn(req, res)).catch((e) => sendError(res, e)); };
  // B12（297 M1）：带请求体（content-length > 0，或分块传输）却不是 application/json → 415，不再被 express.json 跳过后当成空对象
  //   （否则把「只发给某人」的请求误标成 text/plain，user_id 丢失就退化成全员发送）。空体照常放行；全员发送（不带 user_id）的请求体实际接受：空体、{}，或只带 text / basis_version_id 的 JSON 对象（带了其他字段 400；带 user_id 就是逐人发送）。
  const parseJsonBody = (req, res, next) => {
    const hasBody = Number(req.headers['content-length'] || 0) > 0 || req.headers['transfer-encoding'] !== undefined;
    if (hasBody && !req.is('application/json')) {
      return sendError(res, makeError(415, 'SYSBUILD_UNSUPPORTED_MEDIA_TYPE', '请求体必须是 application/json'));
    }
    return express.json({ limit: '32kb' })(req, res, (err) => (
      err ? sendError(res, invalid('请求体不是合法的 JSON')) : next()
    ));
  };
  function bodyOf(req) {
    const b = req.body;
    if (b === undefined || b === null) return {};
    if (typeof b !== 'object' || Array.isArray(b)) throw invalid('请求体必须是 JSON 对象', 'body');
    return b;
  }

  const latestQualifiedBasis = latestQualifiedInitiationBasis; // FB-1e M-1：实现在 packages.js（预估与写端点同一份）

  async function readConfirmedAt(q, projectId, intentId) {
    const ev = await q.get(
      "SELECT payload_json, created_at FROM sysbuild_events WHERE project_id = ? AND object_type = 'send_intent' AND object_id = ? AND event_type = 'send_intent_read_confirmed' ORDER BY id DESC LIMIT 1",
      [projectId, intentId]
    );
    if (!ev) return null;
    // B16（297 M5）：read_at 只放渠道给的阅读时间（没给就是 null，不拿落库 / 查询时刻冒充）；verified_at = 系统查证时刻（旧事件没有该字段时取事件落库时刻）。
    let readAt = null;
    let verifiedAt = ev.created_at || null;
    try {
      const p = JSON.parse(ev.payload_json || '{}');
      if (p && p.read_at) readAt = p.read_at;
      if (p && p.verified_at) verifiedAt = p.verified_at;
    } catch (_) { /* 事件载荷损坏：已读事实仍成立，两个时刻按上面的缺省 */ }
    return { read_at: readAt, verified_at: verifiedAt };
  }

  // 活动（待确认 / 已生效）立项包版本自己冻结的依据：读标志与写端点复用旧包路径同一个函数、同一份事实（FB-1b MED-2）。
  //   ok = 冻结的快照里至少有一版仍合格的立项依据；ids = 仍合格的依据版本编号（写端点带的 basis_version_id 须在其中）。
  async function frozenBasisOf(q, projectId, snapshotJson) {
    const frozen = await materialsCore.initiationBasisOfSnapshot(q, projectId, snapshotJson);
    return { ok: frozen.qualifiedIds.length > 0, ids: frozen.qualifiedIds };
  }

  // FB-2g G1（313 H1）：自动发起所用的来源版本（packages.initiationAutoSource，与写端点同一个函数、同一份按 version_no / id 倒序的版本列表）的编号、状态与修订标识。
  //   来源不是草稿也照算 revision（上一版被撤回、没有草稿时，写端点按这一版的快照建新草稿）；没有任何版本 = null。
  function autoSourceOf(versions) {
    const src = initiationAutoSource(versions);
    return src ? { version_id: src.id, version_no: src.version_no, status: src.status, revision: draftRevision(src.snapshot_json) } : null;
  }

  async function loadInitiationState(q, projectId, access, liveReadMap) {
    const basis = await latestQualifiedBasis(q, projectId);
    const hasBasis = !!basis.version;
    const pkg = await q.get("SELECT id FROM sysbuild_packages WHERE project_id = ? AND batch_id IS NULL AND type = 'initiation' LIMIT 1", [projectId]);
    let versions = [];
    if (pkg) {
      versions = await q.all(
        'SELECT id, version_no, status, effective_at, created_at, snapshot_json FROM sysbuild_package_versions WHERE package_id = ? ORDER BY version_no DESC, id DESC',
        [pkg.id]
      );
    }
    const pendingVer = versions.find((v) => v.status === 'pending') || null;
    const effectiveVer = versions.find((v) => v.status === 'effective') || null;
    const draftVer = versions.find((v) => v.status === 'draft') || null;
    const submittedVer = pendingVer || effectiveVer || null;

    // 确认任务快照（按 party_id 索引）
    const taskByParty = Object.create(null);
    if (submittedVer) {
      const tRows = await q.all(
        `SELECT t.id AS task_id, t.party_id AS party_id,
                r.id AS revision_id, r.status AS status, r.required_member_id AS required_member_id,
                m.user_id AS required_user_id, COALESCE(ru.display_name, ru.username) AS required_name,
                c.decision AS decision, c.created_at AS decided_at, c.reason AS reason
           FROM sysbuild_confirm_tasks t
           JOIN sysbuild_confirm_task_revisions r ON r.task_id = t.id
            AND r.rev_no = (SELECT MAX(r2.rev_no) FROM sysbuild_confirm_task_revisions r2 WHERE r2.task_id = t.id)
           LEFT JOIN sysbuild_members m ON m.id = r.required_member_id
           LEFT JOIN users ru ON ru.id = m.user_id
           LEFT JOIN sysbuild_confirmations c ON c.id = (SELECT MAX(c2.id) FROM sysbuild_confirmations c2 WHERE c2.task_revision_id = r.id)
          WHERE t.project_id = ? AND t.object_type = 'package_version' AND t.object_version_id = ? AND t.purpose = 'package_confirm'
          ORDER BY t.id`,
        [projectId, submittedVer.id]
      );
      for (const tr of tRows) {
        if (tr.party_id !== null) taskByParty[tr.party_id] = tr;
      }
    }

    const parties = await projectParties(q, projectId);
    const activeMembers = await q.all(
      `SELECT m.id AS id, m.party_id AS party_id, m.user_id AS user_id, COALESCE(u.display_name, u.username) AS name
         FROM sysbuild_members m LEFT JOIN users u ON u.id = m.user_id
        WHERE m.project_id = ? AND ${rules.MEMBER_ACTIVE_SQL} ORDER BY m.id`,
      [projectId]
    );
    const projectRow = await q.get('SELECT pm_user_id FROM sysbuild_projects WHERE id = ?', [projectId]);
    const pmUserId = projectRow ? Number(projectRow.pm_user_id) : null;

    const seenUsers = Object.create(null);
    const recipients = [];
    function pushRecipient(item) {
      if (!item || !item.user_id) return;
      const uid = Number(item.user_id);
      if (uid === pmUserId || seenUsers[uid]) return;
      seenUsers[uid] = true;
      recipients.push(item);
    }

    // B18（FB-1d M6，305）：确认任务当前修订要求的确认人不是这位现任领导时，只有任务仍可改发（版本待确认、修订在 rules.REISSUABLE_REVISION_STATUSES 内）才算「确认人已变更，请改发」；
    //   任务已处理（已确认、版本已生效等）时，不把历史确认 / 回执归到现任领导名下。
    //   FB-1e M1（306）：发送名单（recipients）只由现任人员生成，按人去重只在现任集合里做；原确认人的历史（原确认人、该任务修订、原意图与回执）单独放进 former_confirmations（见下面 formerRows），
    //   不参与去重、不占现任人员的名单行——这样原领导改任同方代表（负责人）后，他作为现任代表的知会项照常在名单里、可发送；领导位空缺时历史照样可见。
    //   历史行放在名单之外而不是名单里不参与去重的附加行，是因为后者仍会被「按人找行」的发送 / 逐人查询当成可操作的名单行（同一 user_id 两行，find 取到哪行不确定），
    //   前端也得靠 former_confirmer 标记自己剔除；单独字段让两个口径从结构上分开。
    //   FB-1e L-2：这里的「可改发」只按修订状态判（版本待确认 + 修订状态仍可改发，confirm_reissue.state 用的同一个常量）；改发解析（reissueBlocked：当前没有可作为确认人的人等）是点改发时才算的事实，不在这里判。
    const reissuable = (task) => !!submittedVer && submittedVer.status === 'pending' && rules.REISSUABLE_REVISION_STATUSES.includes(task.status);
    const formerRows = [];
    for (const p of parties) {
      if (p.side !== 'demand') continue;
      const ownerTask = taskByParty[p.id] || null;
      const currentLeaderId = p.owner && p.owner.user_id ? Number(p.owner.user_id) : null;
      const handledByFormer = !!ownerTask && ownerTask.required_user_id !== null && ownerTask.required_user_id !== undefined
        && Number(ownerTask.required_user_id) !== currentLeaderId && !reissuable(ownerTask);
      if (handledByFormer) {
        formerRows.push({
          user_id: Number(ownerTask.required_user_id),
          name: ownerTask.required_name,
          party_id: p.id,
          party_name: p.name,
          party_side: 'demand',
          role_key: 'demand_leader',
          role_label: '需求方领导（原确认人）',
          needs_confirm: true,
        });
      }
      if (currentLeaderId !== null) {
        // 任务已由原确认人处理时，现任领导不是这份任务的确认对象：按普通知会对象（立项通知）进名单，不挂这份已处理任务的状态
        pushRecipient({
          user_id: currentLeaderId,
          name: p.owner.name,
          party_id: p.id,
          party_name: p.name,
          party_side: 'demand',
          role_key: 'demand_leader',
          role_label: '需求方领导',
          needs_confirm: !handledByFormer,
        });
      }
      if (p.delegate && p.delegate.user_id) {
        pushRecipient({
          user_id: Number(p.delegate.user_id),
          name: p.delegate.name,
          party_id: p.id,
          party_name: p.name,
          party_side: 'demand',
          role_key: 'demand_delegate',
          role_label: '需求方负责人',
          needs_confirm: false,
        });
      }
    }
    for (const p of parties) {
      if (p.side !== 'dev') continue;
      const resp = p.delegate || p.owner;
      if (resp && resp.user_id) {
        pushRecipient({
          user_id: Number(resp.user_id),
          name: resp.name,
          party_id: p.id,
          party_name: p.name,
          party_side: 'dev',
          role_key: 'dev_responsible',
          role_label: '开发方负责人',
          needs_confirm: false,
        });
      }
      for (const m of activeMembers) {
        if (m.party_id !== p.id || !m.user_id) continue;
        pushRecipient({
          user_id: Number(m.user_id),
          name: m.name,
          party_id: p.id,
          party_name: p.name,
          party_side: 'dev',
          role_key: 'dev_member',
          role_label: '开发人员',
          needs_confirm: false,
        });
      }
    }

    for (const rec of [...recipients, ...formerRows]) {
      const isFormer = formerRows.includes(rec);
      let intent = null;
      const task = rec.needs_confirm ? taskByParty[rec.party_id] || null : null;
      rec.confirm_status = task ? task.status : (rec.needs_confirm ? 'not_submitted' : null);
      rec.decided_at = task ? (task.decided_at || null) : null;
      rec.task_id = task ? task.task_id : null;
      rec.revision_id = task ? task.revision_id : null;
      // B18（预筛 LOW-2）：确认任务当前修订要求的确认人不是这位现任领导（领导换人后任务还停在旧修订上）→ 名单标「确认人已变更，请改发」，
      //   不为这位领导查 / 写任何确认意图（否则确认请求会发给不是当前必需确认人的人）；出路是在确认任务上改发。
      rec.confirm_owner_changed = !isFormer && !!(rec.needs_confirm && task && Number(task.required_user_id) !== Number(rec.user_id) && reissuable(task));
      rec.confirm_note = rec.confirm_owner_changed ? '确认人已变更，请改发' : (isFormer ? '原确认人（该方领导此后已变更）' : null);

      if (submittedVer && !rec.confirm_owner_changed) {
        if (rec.needs_confirm && task) {
          intent = await q.get(
            `SELECT id, status, attempts, last_error, created_at, updated_at
               FROM sysbuild_send_intents
              WHERE project_id = ? AND ref_type = ? AND ref_id = ? AND recipient_user_id = ?
                AND purpose IN (?, ?)
              ORDER BY id DESC LIMIT 1`,
            [projectId, notifyCore.REF_TYPES.REVISION, task.revision_id, rec.user_id, notifyCore.PURPOSES.CONFIRM_REQUEST, notifyCore.PURPOSES.CONFIRM_REISSUE]
          );
        } else if (!rec.needs_confirm) {
          intent = await q.get(
            `SELECT id, status, attempts, last_error, created_at, updated_at
               FROM sysbuild_send_intents
              WHERE project_id = ? AND purpose = ? AND ref_type = ? AND ref_id = ? AND recipient_user_id = ?
              ORDER BY id DESC LIMIT 1`,
            [projectId, notifyCore.PURPOSES.INITIATION_NOTICE, notifyCore.REF_TYPES.PACKAGE_VERSION, submittedVer.id, rec.user_id]
          );
        }
      }

      const skipped = isSkippedIntent(intent);
      const notifyStatus = !intent || skipped ? 'not_sent' : intent.status;
      rec.intent_id = intent && !skipped ? intent.id : null;
      rec.notify_status = notifyStatus;
      rec.sent_at = notifyStatus === 'sent' ? (intent.updated_at || intent.created_at || null) : null;
      rec.last_error = notifyStatus === 'failed' ? (intent.last_error || '发送失败') : null;

      let readStatus = notifyStatus === 'sent' ? 'unknown' : notifyStatus;
      let readAt = null;
      let readVerifiedAt = null;
      let unqueryableReason = null;
      if (rec.intent_id && notifyStatus === 'sent') {
        const cached = await readConfirmedAt(q, projectId, rec.intent_id);
        if (cached) {
          readStatus = 'read';
          readAt = cached.read_at;
          readVerifiedAt = cached.verified_at;
        } else if (liveReadMap && Object.prototype.hasOwnProperty.call(liveReadMap, rec.intent_id)) {
          const live = liveReadMap[rec.intent_id];
          readStatus = live.read_status || 'unknown';
          readAt = live.read_at || null;
          readVerifiedAt = live.verified_at || null;
          unqueryableReason = live.unqueryable_reason || null;
        }
      }
      rec.read_status = readStatus;
      rec.read_at = readAt;
      rec.read_verified_at = readVerifiedAt;
      rec.unqueryable_reason = unqueryableReason;
    }

    // 标志与写端点同源（B13 / B15）：发送 = opAllowed('initiation_notify_send')，查已读 = opAllowed('initiation_read_query') 再加「这条意图已发送」，
    //   查已读不再看项目当前有没有合格依据（297 M4：依据事后被遮蔽，历史回执照样可查，端点同一判定）。
    //   复用旧包路径（已有待确认 / 已生效版本）时，发送还要求该版本自己冻结的依据仍合格（frozen_basis_ok），与写端点同一个 frozenBasisOf。
    const frozen = submittedVer ? await frozenBasisOf(q, projectId, submittedVer.snapshot_json) : null;
    // B32（302 M1 / S1 预筛 M5）：还没有待确认 / 已生效立项版本时，发送通知会自动发起立项确认——把「发起会被什么挡住」结构化给前端主动显示，不等点了发送才报错。
    //   预估口径见 packages.js initiationSubmitBlock（与立项卡同一个函数）。
    //   FB-1d M2（305）：发送标志与 submit_block 同一判定——有阻塞原因（确认人缺失、草稿保留已删除自建卡引用……）时 can_send / actions.send_notify 为假，
    //   不再出现「标志说能发、点了发送在自动发起时被拦」。
    const submitBlock = submittedVer ? null : await initiationSubmitBlock(q, access, projectId, basis); // FB-1f L2：同一个 basis 对象（上面 :109 读出的），预估不再查依据；FB-2e B3：hasBasis 由 basis 派生，与上面 :110 同源
    const canSendOp = rules.opAllowed('initiation_notify_send', access, access.project, { hasBasis }) && (frozen === null || frozen.ok) && submitBlock === null;
    const canQueryOp = rules.opAllowed('initiation_read_query', access, access.project, {});
    // 历史行（原确认人，FB-1e M1）不可发送（任务已处理、不再确认），回执仍可查：查已读标志沿用「这条意图已发送」。
    for (const rec of [...recipients, ...formerRows]) {
      const confirmOpen = !rec.needs_confirm || rec.confirm_status === 'not_submitted' || rec.confirm_status === 'pending';
      rec.can_send = !formerRows.includes(rec) && canSendOp && rec.notify_status !== 'sent' && confirmOpen && !rec.confirm_owner_changed;
      rec.can_query_read = canQueryOp && rec.notify_status === 'sent' && !!rec.intent_id;
    }
    const hasSubmitted = !!submittedVer;
    const hasUnsentOrFailed = !hasSubmitted || recipients.some((r) => r.can_send);
    const hasAnySent = [...recipients, ...formerRows].some((r) => r.notify_status === 'sent' && r.intent_id);

    return {
      project_id: projectId,
      has_basis: hasBasis,
      latest_basis_version_id: basis.version ? basis.version.id : null,
      // FB-1b MED-2：复用旧包路径用的是该版本冻结的依据，不是最新依据；没有活动版本时为 null / [] / null（走自动建包路径，用最新依据）。
      frozen_basis_version_id: frozen && frozen.ids.length ? frozen.ids[0] : null,
      frozen_basis_version_ids: frozen ? frozen.ids : [],
      frozen_basis_ok: frozen ? frozen.ok : null,
      package_version: submittedVer
        ? { id: submittedVer.id, version_no: submittedVer.version_no, status: submittedVer.status, effective_at: submittedVer.effective_at || null }
        : draftVer
          ? { id: draftVer.id, version_no: draftVer.version_no, status: draftVer.status, effective_at: null }
          : null,
      recipients,
      former_confirmations: formerRows, // FB-1e M1：原确认人的历史（不是发送名单；字段同名单行，can_send 恒假、confirm_note 固定为原确认人说明）
      submit_block: submitBlock,
      auto_source: submittedVer ? null : autoSourceOf(versions), // FB-2g G1：有待确认 / 已生效版本时走复用路径，不读草稿，恒为 null
      can_submit: !submittedVer && canSendOp, // canSendOp 已含「发起没被阻塞」（submitBlock === null）
      actions: {
        send_notify: canSendOp && hasUnsentOrFailed,
        query_read: canQueryOp && (hasBasis || hasAnySent),
        has_any_sent: hasAnySent,
      },
    };
  }

  // ── GET /sysbuild/projects/:id/initiation/notifications（纯读）──────────────────────────
  router.get('/sysbuild/projects/:id/initiation/notifications', handle(async (req, res) => {
    const pid = rules.parseId(req.params.id);
    if (!pid) throw invalid('项目编号不合法', 'id');
    const out = await db.withRead(async (q) => {
      const access = await rules.loadProjectAccess(q, pid, req.user, accessOpts());
      rules.assertVisible(access);
      return loadInitiationState(q, pid, access, null);
    });
    res.json(out);
  }));

  // ── POST /sysbuild/projects/:id/initiation/notify：发送立项通知（支持按 user_id 逐人独立发送，未提交时自动发起立项确认）──
  router.post('/sysbuild/projects/:id/initiation/notify', parseJsonBody, handle(async (req, res) => {
    const pid = rules.parseId(req.params.id);
    if (!pid) throw invalid('项目编号不合法', 'id');
    const body = bodyOf(req);
    for (const k of Object.keys(body)) {
      if (k !== 'text' && k !== 'user_id' && k !== 'basis_version_id' && k !== 'expected_package_version_id' && k !== 'expected_source_version_id' && k !== 'expected_source_revision') throw invalid(`不支持的字段 ${k}`, k);
    }
    // FB-2e B1（308 H1）：页面所见的待确认 / 已生效立项版本编号。（FB-2z-s4a 起键必带，见下）正整数 = 页面所见版本；null = 页面所见没有活动版本（自动建包路径）；其余值 400。
    //   比对在写事务内选出 activeVer 之后、任何写入之前（见下）。只收 JSON 数字，字符串不放过（页面带的是渲染时那份数据里的数字编号）。
    //   FB-2z-s4a（347 H2，用户 12-07 裁定）：该字段必带（页面没有活动版本时显式 null），缺 → 400（带字段名）；不再有「键不存在 = 不核」。
    if (!Object.prototype.hasOwnProperty.call(body, 'expected_package_version_id')) throw invalid('缺少 expected_package_version_id（页面所见的立项确认版本编号，页面没有活动版本时传 null）', 'expected_package_version_id');
    let expectedPkgVerId = null;
    {
      const raw = body.expected_package_version_id;
      if (raw !== null) {
        if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw <= 0) throw invalid('页面所见的立项确认版本编号不合法', 'expected_package_version_id');
        expectedPkgVerId = raw;
      }
    }
    // FB-2g G1（313 H1）：页面所见的自动发起来源（读接口 auto_source）。expected_source_version_id：JSON 正整数 = 页面所见的来源版本，null = 页面所见一个版本都没有；FB-2z-s4a 起进入自动发起分支时键必带（事务内判，缺 → 400），复用分支不要求；
    //   expected_source_revision：来源编号为正整数时必带（字符串），为 null 或键不存在时不得带。比对在写事务内、自动发起分支里（没有活动版本那一支）、建包 / 建草稿 / 改写草稿 / 发起之前；复用分支不核。
    let hasExpectedSource = false;
    let expectedSourceVerId = null;
    let expectedSourceRevision = null;
    if (Object.prototype.hasOwnProperty.call(body, 'expected_source_version_id')) {
      hasExpectedSource = true;
      const raw = body.expected_source_version_id;
      if (raw !== null) {
        if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw <= 0) throw invalid('页面所见的立项草稿来源版本编号不合法', 'expected_source_version_id');
        expectedSourceVerId = raw;
      }
    }
    if (Object.prototype.hasOwnProperty.call(body, 'expected_source_revision')) {
      if (!hasExpectedSource || expectedSourceVerId === null) throw invalid('页面所见没有立项草稿来源时不能带 expected_source_revision', 'expected_source_revision');
      if (typeof body.expected_source_revision !== 'string' || !body.expected_source_revision) throw invalid('页面所见的立项草稿来源修订必须是非空字符串', 'expected_source_revision');
      expectedSourceRevision = body.expected_source_revision;
    } else if (expectedSourceVerId !== null) {
      throw invalid('带 expected_source_version_id 时必须同时带 expected_source_revision', 'expected_source_revision');
    }
    const givenText = readOptionalText(body.text, 'text', TEXT_MAX);
    let targetUserId = null;
    if (Object.prototype.hasOwnProperty.call(body, 'user_id') && body.user_id !== undefined) {
      targetUserId = rules.parseId(body.user_id);
      if (!targetUserId) throw invalid('人员编号不合法', 'user_id');
    }
    // B11（301 H1）：页面上 PM 核对过的立项依据版本编号（GET 的 latest_basis_version_id）。自动建包提交路径必带；复用路径带了就要对得上。
    let givenBasisVersionId = null;
    if (Object.prototype.hasOwnProperty.call(body, 'basis_version_id') && body.basis_version_id !== undefined && body.basis_version_id !== null) {
      givenBasisVersionId = rules.parseId(body.basis_version_id);
      if (!givenBasisVersionId) throw invalid('依据版本编号不合法', 'basis_version_id');
    }
    const user = req.user;
    const uid = Number(user.id);
    const opName = operatorNameOf(user);

    const txnOut = await db.withWriteTxn(async (q) => {
      const access = await rules.loadProjectAccess(q, pid, user, accessOpts());
      rules.assertVisible(access);
      const basis = await latestQualifiedBasis(q, pid);
      // B13：权限 → 项目状态 → 有无合格依据，三步同一条动作规则（读接口 can_send / actions.send_notify 同源）。
      rules.assertOp('initiation_notify_send', access, access.project, { hasBasis: !!basis.version });

      if (targetUserId !== null) {
        const preState = await loadInitiationState(q, pid, access, null);
        const preRec = preState.recipients.find((r) => r.user_id === targetUserId);
        if (!preRec) throw stateError('该人员不在当前项目的立项通知名单中');
        if (preRec.confirm_owner_changed) throw stateError('该需求方领导的确认人已变更，请先在确认任务上改发');
        if (preRec.needs_confirm && preRec.notify_status !== 'sent' && preRec.confirm_status !== 'not_submitted' && preRec.confirm_status !== 'pending') {
          throw stateError('该需求方领导当前立项确认已处理，无需再发送确认通知');
        }
      }

      const projRow = await q.get('SELECT goal FROM sysbuild_projects WHERE id = ?', [pid]);
      let pkg = await q.get("SELECT id FROM sysbuild_packages WHERE project_id = ? AND batch_id IS NULL AND type = 'initiation' LIMIT 1", [pid]);
      let versions = pkg
        ? await q.all('SELECT id, version_no, status, snapshot_json FROM sysbuild_package_versions WHERE package_id = ? ORDER BY version_no DESC, id DESC', [pkg.id])
        : [];
      // 选版与 loadInitiationState 同一口径：待确认优先，其次已生效。
      let activeVer = versions.find((v) => v.status === 'pending') || versions.find((v) => v.status === 'effective') || null;
      // FB-2e B1（308 H1）：页面所见的确认版本与此刻的活动版本对不上（待确认版本被撤回又重新发起、页面所见没有版本而此刻已有……）→ 409，不按新版本替旧页面发送。
      //   放在选出 activeVer 之后、建包 / 建草稿 / 提交 / 建意图之前（事务内读，随后的写同事务）。
      if (expectedPkgVerId === null ? activeVer !== null : (!activeVer || Number(activeVer.id) !== expectedPkgVerId)) {
        throw stateError('立项确认版本已变化，请刷新后重试');
      }
      let submittedNow = false;
      const initiationPkg = { type: 'initiation' }; // 手动入口 target 构造用的包形态（立项包不挂批次，batchStatus 恒 undefined）

      if (activeVer) {
        // B10（297 H1）：复用已有待确认 / 已生效的立项包版本，要核它自己冻结的依据（快照里的立项依据版本）仍合格，不能只看「项目当前有一版合格依据」。
        const frozen = await frozenBasisOf(q, pid, activeVer.snapshot_json);
        if (!frozen.ok) throw stateError('当前立项确认引用的依据已失效，请重新提交');
        if (givenBasisVersionId !== null && !frozen.ids.includes(givenBasisVersionId)) {
          throw stateError('您核对的立项依据版本不是当前立项确认引用的版本，请刷新后重试');
        }
      } else {
        // B11：自动建包提交路径必须带 basis_version_id，且等于此刻最新合格依据版本（页面核对后依据又换了版 → 409，不替 PM 提交没核对过的版本）。
        if (givenBasisVersionId === null) throw invalid('须带 basis_version_id（您核对的立项依据版本编号）', 'basis_version_id');
        // FB-2z-s4a（347 H2）：自动发起分支必带 expected_source_version_id（页面一个版本都没有时显式 null），缺 → 400；有来源版本时 expected_source_revision 必带（路由入口已校验，缺 → 400）。
        if (!hasExpectedSource) throw invalid('缺少 expected_source_version_id（页面所见的立项草稿来源版本编号，页面没有任何版本时传 null）', 'expected_source_version_id');
        if (givenBasisVersionId !== basis.version.id) throw stateError('立项依据已更新，您核对的不是当前合格依据版本，请刷新后重试');
        // FB-2g G1（313 H1）：页面所见的自动发起来源与此刻的来源（packages.initiationAutoSource，与读接口 auto_source 同一个函数）对不上 → 409；放在建包 / 建草稿 / 改写草稿 / 发起之前。
        //   页面说没有版本而此刻有来源、页面给了编号而此刻没有来源或编号不同、编号相同而来源快照的修订不同，都不替旧页面提交此刻的草稿内容。
        //   FB-2z-s4a（347 H2）：这一比对已覆盖「草稿已被别人编辑」——versions 与下面的改写草稿、submitVersion 读到的草稿同属本写事务（单写连接，期间别人写不进来），
        //   改写草稿的来源就是 initiationAutoSource(versions)（有草稿取草稿，否则取最新一版，见 packages.initiationAutoSnapshot），这里比的正是它的编号与快照修订；
        //   所以不再另给 submitVersion 传 expectedRevision（此时草稿已被本事务改写，它的修订是新值，拿页面所见的来源修订去比反而恒不符）。
        //   hasExpectedSource 在这一支里恒为真（上一行已要求必带），条件保留是为了不动既有的变异锚点。
        if (hasExpectedSource) {
          const nowSource = initiationAutoSource(versions);
          const same = expectedSourceVerId === null
            ? nowSource === null
            : !!nowSource && Number(nowSource.id) === expectedSourceVerId && draftRevision(nowSource.snapshot_json) === expectedSourceRevision;
          if (!same) throw stateError('立项草稿已变化，请刷新后重试');
        }
        if (!pkg) {
          rules.assertOp('package_create', access, access.project, { type: 'initiation', exists: false, batchStatus: undefined });
          const insPkg = await q.run("INSERT INTO sysbuild_packages (project_id, batch_id, type, created_by) VALUES (?, NULL, 'initiation', ?)", [pid, uid]);
          pkg = { id: insPkg.lastID };
          await writeEvent(q, {
            projectId: pid, objectType: 'package', objectId: pkg.id, eventType: 'package_created',
            payload: { type: 'initiation', batch_id: null }, operatorId: uid, operatorName: opName,
          });
        }
        let draft = versions.find((v) => v.status === 'draft') || null;
        if (!draft) {
          rules.assertOp('package_version_create', access, access.project, newVersionTarget(versions, initiationPkg, undefined));
          const prev = versions[0] || null;
          const nextNo = prev ? prev.version_no + 1 : 1;
          const prevSnap = prev ? materialsCore.snapshotObject(prev.snapshot_json) : {};
          delete prevSnap.no_written_basis_reason;
          const insVer = await q.run(
            "INSERT INTO sysbuild_package_versions (package_id, version_no, parent_overall_version_id, form, status, snapshot_json, created_by) VALUES (?, ?, NULL, NULL, 'draft', ?, ?)",
            [pkg.id, nextNo, JSON.stringify(prevSnap), uid]
          );
          draft = { id: insVer.lastID, version_no: nextNo, status: 'draft', snapshot_json: JSON.stringify(prevSnap) };
          await writeEvent(q, {
            projectId: pid, objectType: 'package_version', objectId: draft.id, eventType: 'package_version_created',
            payload: { package_id: pkg.id, version_no: nextNo, form: null, parent_overall_version_id: null },
            operatorId: uid, operatorName: opName,
          });
        }
        rules.assertOp('package_version_edit', access, access.project, versionTarget(draft, initiationPkg, undefined));
        // FB-1e M-1：将要提交的快照由 packages.js initiationAutoSnapshot 构造，发起预估（立项卡 / 通知 GET 的 submit_block）调的是同一个函数。
        //   versions 是建草稿之前读到的版本表：有草稿取草稿快照，没有草稿取 versions[0]（刚建的草稿就是按它复制的），两种情形这个函数选的来源一致。
        const snap = initiationAutoSnapshot(versions, basis, { givenText, goal: projRow ? projRow.goal : null });
        const snapText = JSON.stringify(snap);
        const up = await q.run(
          "UPDATE sysbuild_package_versions SET snapshot_json = ?, updated_at = datetime('now','localtime') WHERE id = ? AND status = 'draft'",
          [snapText, draft.id]
        );
        if (up.changes === 0) throw stateError('立项草稿状态已变化，请刷新后重试');
        await writeEvent(q, {
          projectId: pid, objectType: 'package_version', objectId: draft.id, eventType: 'package_version_edited',
          payload: { package_id: pkg.id, version_no: draft.version_no, bytes: Buffer.byteLength(snapText, 'utf8') },
          operatorId: uid, operatorName: opName,
        });
        await submitVersion(q, user, draft.id, targetUserId !== null ? { skipAutoIntent: true } : undefined);
        activeVer = { id: draft.id, version_no: draft.version_no, status: 'pending' };
        submittedNow = true;
      }

      const deliverSet = Object.create(null);
      const deliverIds = [];
      const addDeliver = (id) => {
        if (!id || deliverSet[id]) return;
        deliverSet[id] = true;
        deliverIds.push(id);
      };
      // 把本事务 submitVersion 刚写入的确认人意图收进来，由下方同步发送并回传实时结果，避免与 setImmediate 竞态重复派发。
      //   FB-1d H1（305）：逐人发送（带 user_id）时，自动提交只建确认任务、不建任何发送意图（submitVersion 带 skipAutoIntent，confirm-core.createTaskWithRevision 据此不写确认请求意图），
      //   其他确认人由 PM 之后逐人发送时才各建各的意图（下面的循环只处理 targetRecipients）。这里再加一道 fail-closed：逐人模式下本事务一旦登记了任何自动意图
      //   （说明上游抑制失效），整个事务回滚——不能把它们同步投递、也不能留成 pending 等自动派发 / 补发扫描 / 就绪扫描替它们外发给不是指定的人。
      if (Array.isArray(q.sendIntentIds)) {
        if (targetUserId !== null && q.sendIntentIds.length > 0) {
          throw makeError(500, 'SYSBUILD_INTERNAL', '内部错误：逐人发送不应产生其他人员的自动发送意图');
        }
        for (const id of q.sendIntentIds) addDeliver(id);
        q.sendIntentIds.length = 0;
      }

      const currentState = await loadInitiationState(q, pid, access, null);
      const targetRecipients = targetUserId !== null
        ? currentState.recipients.filter((r) => r.user_id === targetUserId)
        : currentState.recipients;
      let alreadySent = 0;
      let confirmChanged = 0;
      for (const rec of targetRecipients) {
        if (rec.confirm_owner_changed) { confirmChanged += 1; continue; } // B18：确认人已变更，不写意图（单发已在上面 409 拒绝）
        if (rec.needs_confirm) {
          if (rec.notify_status === 'sent') {
            alreadySent += 1;
          } else if (rec.intent_id) {
            addDeliver(rec.intent_id);
          } else if (rec.revision_id && rec.confirm_status === 'pending') {
            const newId = await notifyCore.enqueueSendIntent(q, {
              projectId: pid,
              purpose: notifyCore.PURPOSES.CONFIRM_REQUEST,
              refType: notifyCore.REF_TYPES.REVISION,
              refId: rec.revision_id,
              recipientUserId: rec.user_id,
              manual: true,
            });
            addDeliver(newId);
          }
          continue;
        }
        if (rec.notify_status === 'sent') {
          alreadySent += 1;
        } else if (rec.intent_id && (rec.notify_status === 'failed' || rec.notify_status === 'pending')) {
          addDeliver(rec.intent_id);
        } else {
          const newId = await notifyCore.enqueueSendIntent(q, {
            projectId: pid,
            purpose: notifyCore.PURPOSES.INITIATION_NOTICE,
            refType: notifyCore.REF_TYPES.PACKAGE_VERSION,
            refId: activeVer.id,
            recipientUserId: rec.user_id,
            manual: true,
          });
          addDeliver(newId);
        }
      }
      return { submittedNow, deliverIds, alreadySent, confirmChanged };
    });

    // B17（297 L1）：按本轮选中的意图及其投递结果计数；未发出的几类（正在发送 / 状态冲突 / 意图已不存在 / 确认人已变更）单列，不混进「失败」。
    const summary = { sent: 0, failed: 0, skipped: 0, already_sent: txnOut.alreadySent, in_flight: 0, conflict: 0, gone: 0, confirm_changed: txnOut.confirmChanged };
    for (const id of txnOut.deliverIds) {
      const resDeliver = await notifier.deliverIntent(id, { operator: user, via: 'manual' });
      if (resDeliver.outcome === 'sent') summary.sent += 1;
      else if (resDeliver.outcome === 'already_sent') summary.already_sent += 1; // FB-1d L1（305 B17）：另一轮投递已先发出的，计「已发送过」，不算本次发送成功
      else if (resDeliver.outcome === 'failed' || resDeliver.outcome === 'error') summary.failed += 1;
      else if (resDeliver.outcome === 'skipped') summary.skipped += 1;
      else if (resDeliver.outcome === 'in_flight') summary.in_flight += 1;
      else if (resDeliver.outcome === 'conflict') summary.conflict += 1;
      else if (resDeliver.outcome === 'gone') summary.gone += 1;
    }

    const finalState = await db.withRead(async (q) => {
      const access = await rules.loadProjectAccess(q, pid, user, accessOpts());
      rules.assertVisible(access);
      return loadInitiationState(q, pid, access, null);
    });
    res.json({ ...finalState, submitted: txnOut.submittedNow, target_user_id: targetUserId, summary });
  }));

  // ── POST /sysbuild/projects/:id/initiation/read-status：查询立项通知钉钉已读状态（支持按 user_id 逐人查询）──
  router.post('/sysbuild/projects/:id/initiation/read-status', parseJsonBody, handle(async (req, res) => {
    const pid = rules.parseId(req.params.id);
    if (!pid) throw invalid('项目编号不合法', 'id');
    const body = bodyOf(req);
    for (const k of Object.keys(body)) {
      if (k !== 'user_id') throw invalid(`不支持的字段 ${k}`, k);
    }
    let targetUserId = null;
    if (Object.prototype.hasOwnProperty.call(body, 'user_id') && body.user_id !== undefined) {
      targetUserId = rules.parseId(body.user_id);
      if (!targetUserId) throw invalid('人员编号不合法', 'user_id');
    }
    const user = req.user;
    const pre = await db.withRead(async (q) => {
      const access = await rules.loadProjectAccess(q, pid, user, accessOpts());
      rules.assertVisible(access);
      rules.assertOp('initiation_read_query', access, access.project, {}); // B13：与名单行 can_query_read 同一条动作规则
      return loadInitiationState(q, pid, access, null);
    });
    // FB-1e M1：查已读的对象 = 发送名单 + 原确认人历史（原确认人收到的确认请求回执仍可查，与移出名单前一致）
    const preAll = [...pre.recipients, ...pre.former_confirmations];
    if (targetUserId !== null && !preAll.some((r) => r.user_id === targetUserId)) {
      throw stateError('该人员不在当前项目的立项通知名单中');
    }
    const preTargets = targetUserId !== null
      ? preAll.filter((r) => r.user_id === targetUserId)
      : preAll;
    // B15（297 M4）：查询资格 = 名单行的 can_query_read（「这条意图已发送」，不看项目当前有没有合格依据），与 GET 同一判定。
    const queriedRecs = preTargets.filter((r) => r.can_query_read === true);
    const sentIntentIds = queriedRecs.map((r) => r.intent_id);
    const liveMap = sentIntentIds.length > 0 ? await notifier.queryIntentsReadStatus(sentIntentIds, user) : Object.create(null);
    const updated = await db.withRead(async (q) => {
      const access = await rules.loadProjectAccess(q, pid, user, accessOpts());
      rules.assertVisible(access);
      return loadInitiationState(q, pid, access, liveMap);
    });
    // B17（297 L1）：汇总只按「本轮选中的意图 + 它们的查询结果（liveMap）」计数，不再混用查询后重新加载的名单（查询期间改发了确认人，新意图不会被误记成不可查询）；
    //   没被选中查询的名单行按查询前的发送状态单列：待发送 pending、发送失败 failed、其余 not_sent，都没有向钉钉发过请求。
    const summary = { queried: queriedRecs.length, read: 0, unread: 0, unqueryable: 0, not_sent: 0, failed: 0, pending: 0 };
    const pickedIntentIds = new Set(sentIntentIds);
    for (const r of queriedRecs) {
      const live = liveMap[r.intent_id];
      const st = live ? live.read_status : 'unqueryable';
      if (st === 'read') summary.read += 1;
      else if (st === 'unread') summary.unread += 1;
      else if (st === 'not_sent') summary.not_sent += 1;
      else if (st === 'failed') summary.failed += 1;
      else summary.unqueryable += 1;
    }
    for (const r of preTargets) {
      if (pickedIntentIds.has(r.intent_id)) continue;
      if (r.notify_status === 'pending') summary.pending += 1;
      else if (r.notify_status === 'failed') summary.failed += 1;
      else summary.not_sent += 1;
    }
    res.json({ ...updated, target_user_id: targetUserId, summary });
  }));

  return { router };
}

module.exports = { createInitiationNotifyRoutes };

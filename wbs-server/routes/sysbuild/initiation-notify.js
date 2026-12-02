'use strict';

const express = require('express');
const rules = require('./rules');
const { makeError } = require('./db');
const { writeEvent } = require('./events');
const materialsCore = require('./materials-core');
const notifyCore = require('./notify-core');

const TEXT_MAX = 12000;
const DEFAULT_INITIATION_TEXT = '已上传书面立项依据，现发起立项确认并同步通知项目相关人员。';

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
      return res.status(err.status).json(body);
    }
    const cause = err && (err.cause || err);
    logger.error(`[sysbuild] 立项通知接口内部错误: ${(cause && cause.message) || String(err)}`);
    if (isBiz) return res.status(err.status).json({ code: err.code, message: err.message });
    return res.status(500).json({ code: 'SYSBUILD_INTERNAL', message: '内部错误' });
  }
  const handle = (fn) => (req, res) => { Promise.resolve().then(() => fn(req, res)).catch((e) => sendError(res, e)); };
  const parseJsonBody = (req, res, next) => express.json({ limit: '32kb' })(req, res, (err) => (
    err ? sendError(res, invalid('请求体不是合法的 JSON')) : next()
  ));
  function bodyOf(req) {
    const b = req.body;
    if (b === undefined || b === null) return {};
    if (typeof b !== 'object' || Array.isArray(b)) throw invalid('请求体必须是 JSON 对象', 'body');
    return b;
  }

  async function latestQualifiedBasis(q, projectId) {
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
      if (materialCoreUsable(selected)) return { node, material: mat, version: v, allVersionIds };
    }
    return { node, material: mat, version: null, allVersionIds };
  }

  function materialCoreUsable(selected) {
    return materialsCore.isQualifiedVersion(selected);
  }

  async function readConfirmedAt(q, projectId, intentId) {
    const ev = await q.get(
      "SELECT payload_json, created_at FROM sysbuild_events WHERE project_id = ? AND object_type = 'send_intent' AND object_id = ? AND event_type = 'send_intent_read_confirmed' ORDER BY id DESC LIMIT 1",
      [projectId, intentId]
    );
    if (!ev) return null;
    try {
      const p = JSON.parse(ev.payload_json || '{}');
      if (p && p.read_at) return p.read_at;
    } catch (_) {
      return ev.created_at || null;
    }
    return ev.created_at || null;
  }

  async function loadInitiationState(q, projectId, access, liveReadMap) {
    const basis = await latestQualifiedBasis(q, projectId);
    const hasBasis = !!basis.version;
    const pkg = await q.get("SELECT id FROM sysbuild_packages WHERE project_id = ? AND batch_id IS NULL AND type = 'initiation' LIMIT 1", [projectId]);
    let versions = [];
    if (pkg) {
      versions = await q.all(
        'SELECT id, version_no, status, effective_at, created_at FROM sysbuild_package_versions WHERE package_id = ? ORDER BY version_no DESC, id DESC',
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
                m.user_id AS required_user_id,
                c.decision AS decision, c.created_at AS decided_at, c.reason AS reason
           FROM sysbuild_confirm_tasks t
           JOIN sysbuild_confirm_task_revisions r ON r.task_id = t.id
            AND r.rev_no = (SELECT MAX(r2.rev_no) FROM sysbuild_confirm_task_revisions r2 WHERE r2.task_id = t.id)
           LEFT JOIN sysbuild_members m ON m.id = r.required_member_id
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

    for (const p of parties) {
      if (p.side !== 'demand') continue;
      if (p.owner && p.owner.user_id) {
        pushRecipient({
          user_id: Number(p.owner.user_id),
          name: p.owner.name,
          party_id: p.id,
          party_name: p.name,
          party_side: 'demand',
          role_key: 'demand_leader',
          role_label: '需求方领导',
          needs_confirm: true,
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

    for (const rec of recipients) {
      let intent = null;
      const task = rec.needs_confirm ? taskByParty[rec.party_id] || null : null;
      rec.confirm_status = task ? task.status : (rec.needs_confirm ? 'not_submitted' : null);
      rec.decided_at = task ? (task.decided_at || null) : null;
      rec.task_id = task ? task.task_id : null;
      rec.revision_id = task ? task.revision_id : null;

      if (submittedVer) {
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
      let unqueryableReason = null;
      if (rec.intent_id && notifyStatus === 'sent') {
        const cachedAt = await readConfirmedAt(q, projectId, rec.intent_id);
        if (cachedAt) {
          readStatus = 'read';
          readAt = cachedAt;
        } else if (liveReadMap && Object.prototype.hasOwnProperty.call(liveReadMap, rec.intent_id)) {
          const live = liveReadMap[rec.intent_id];
          readStatus = live.read_status || 'unknown';
          readAt = live.read_at || null;
          unqueryableReason = live.unqueryable_reason || null;
        }
      }
      rec.read_status = readStatus;
      rec.read_at = readAt;
      rec.unqueryable_reason = unqueryableReason;
    }

    const isPm = rules.canActAsPm(access);
    const canMaintain = rules.projectAllowsWrite(access.project.status, 'maintain');
    for (const rec of recipients) {
      const confirmOpen = !rec.needs_confirm || rec.confirm_status === 'not_submitted' || rec.confirm_status === 'pending';
      rec.can_send = isPm && canMaintain && hasBasis && rec.notify_status !== 'sent' && confirmOpen;
      rec.can_query_read = isPm && hasBasis && rec.notify_status === 'sent' && !!rec.intent_id;
    }
    const hasSubmitted = !!submittedVer;
    const hasUnsentOrFailed = !hasSubmitted || recipients.some((r) => r.can_send);
    const hasAnySent = recipients.some((r) => r.notify_status === 'sent' && r.intent_id);

    return {
      project_id: projectId,
      has_basis: hasBasis,
      latest_basis_version_id: basis.version ? basis.version.id : null,
      package_version: submittedVer
        ? { id: submittedVer.id, version_no: submittedVer.version_no, status: submittedVer.status, effective_at: submittedVer.effective_at || null }
        : draftVer
          ? { id: draftVer.id, version_no: draftVer.version_no, status: draftVer.status, effective_at: null }
          : null,
      recipients,
      actions: {
        send_notify: isPm && canMaintain && hasBasis && hasUnsentOrFailed,
        query_read: isPm && hasBasis,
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
      if (k !== 'text' && k !== 'user_id') throw invalid(`不支持的字段 ${k}`, k);
    }
    const givenText = readOptionalText(body.text, 'text', TEXT_MAX);
    let targetUserId = null;
    if (Object.prototype.hasOwnProperty.call(body, 'user_id') && body.user_id !== undefined) {
      targetUserId = rules.parseId(body.user_id);
      if (!targetUserId) throw invalid('人员编号不合法', 'user_id');
    }
    const user = req.user;
    const uid = Number(user.id);
    const opName = operatorNameOf(user);

    const txnOut = await db.withWriteTxn(async (q) => {
      const access = await rules.loadProjectAccess(q, pid, user, accessOpts());
      rules.assertVisible(access);
      if (!rules.canActAsPm(access)) throw makeError(403, 'SYSBUILD_FORBIDDEN', '没有权限执行该操作');
      if (!rules.projectAllowsWrite(access.project.status, 'maintain')) {
        throw makeError(409, 'SYSBUILD_PROJECT_READONLY', '当前项目状态不允许发送立项通知');
      }
      const basis = await latestQualifiedBasis(q, pid);
      if (!basis.version) throw stateError('请先新建立项依据（须上传书面附件），不允许无书面依据立项');

      if (targetUserId !== null) {
        const preState = await loadInitiationState(q, pid, access, null);
        const preRec = preState.recipients.find((r) => r.user_id === targetUserId);
        if (!preRec) throw stateError('该人员不在当前项目的立项通知名单中');
        if (preRec.needs_confirm && preRec.notify_status !== 'sent' && preRec.confirm_status !== 'not_submitted' && preRec.confirm_status !== 'pending') {
          throw stateError('该需求方领导当前立项确认已处理，无需再发送确认通知');
        }
      }

      const projRow = await q.get('SELECT goal FROM sysbuild_projects WHERE id = ?', [pid]);
      let pkg = await q.get("SELECT id FROM sysbuild_packages WHERE project_id = ? AND batch_id IS NULL AND type = 'initiation' LIMIT 1", [pid]);
      let versions = pkg
        ? await q.all('SELECT id, version_no, status, snapshot_json FROM sysbuild_package_versions WHERE package_id = ? ORDER BY version_no DESC, id DESC', [pkg.id])
        : [];
      let activeVer = versions.find((v) => v.status === 'pending' || v.status === 'effective') || null;
      let submittedNow = false;

      if (!activeVer) {
        if (!pkg) {
          const insPkg = await q.run("INSERT INTO sysbuild_packages (project_id, batch_id, type, created_by) VALUES (?, NULL, 'initiation', ?)", [pid, uid]);
          pkg = { id: insPkg.lastID };
          await writeEvent(q, {
            projectId: pid, objectType: 'package', objectId: pkg.id, eventType: 'package_created',
            payload: { type: 'initiation', batch_id: null }, operatorId: uid, operatorName: opName,
          });
        }
        let draft = versions.find((v) => v.status === 'draft') || null;
        if (!draft) {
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
        const snap = materialsCore.snapshotObject(draft.snapshot_json);
        delete snap.no_written_basis_reason;
        const oldBasisIds = new Set(basis.allVersionIds.map(Number));
        const keptIds = (Array.isArray(snap.material_version_ids) ? snap.material_version_ids : [])
          .map(Number)
          .filter((id) => Number.isSafeInteger(id) && id > 0 && !oldBasisIds.has(id));
        keptIds.push(basis.version.id);
        snap.material_version_ids = Array.from(new Set(keptIds));
        const existingText = typeof snap.text === 'string' ? snap.text.trim() : '';
        const basisText = typeof basis.version.body === 'string' ? basis.version.body.trim() : '';
        const goalText = projRow && typeof projRow.goal === 'string' ? projRow.goal.trim() : '';
        snap.text = givenText || existingText || basisText || goalText || DEFAULT_INITIATION_TEXT;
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
      if (Array.isArray(q.sendIntentIds)) {
        for (const id of q.sendIntentIds) addDeliver(id);
        q.sendIntentIds.length = 0;
      }

      const currentState = await loadInitiationState(q, pid, access, null);
      const targetRecipients = targetUserId !== null
        ? currentState.recipients.filter((r) => r.user_id === targetUserId)
        : currentState.recipients;
      let alreadySent = 0;
      for (const rec of targetRecipients) {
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
      return { submittedNow, deliverIds, alreadySent };
    });

    const summary = { sent: 0, failed: 0, skipped: 0, already_sent: txnOut.alreadySent };
    for (const id of txnOut.deliverIds) {
      const resDeliver = await notifier.deliverIntent(id, { operator: user, via: 'manual' });
      if (resDeliver.outcome === 'sent' || resDeliver.outcome === 'already_sent') summary.sent += 1;
      else if (resDeliver.outcome === 'failed' || resDeliver.outcome === 'error') summary.failed += 1;
      else if (resDeliver.outcome === 'skipped') summary.skipped += 1;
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
      if (!rules.canActAsPm(access)) throw makeError(403, 'SYSBUILD_FORBIDDEN', '没有权限执行该操作');
      return loadInitiationState(q, pid, access, null);
    });
    if (targetUserId !== null && !pre.recipients.some((r) => r.user_id === targetUserId)) {
      throw stateError('该人员不在当前项目的立项通知名单中');
    }
    const preTargets = targetUserId !== null
      ? pre.recipients.filter((r) => r.user_id === targetUserId)
      : pre.recipients;
    const sentIntentIds = preTargets
      .filter((r) => r.notify_status === 'sent' && r.intent_id)
      .map((r) => r.intent_id);
    const liveMap = sentIntentIds.length > 0 ? await notifier.queryIntentsReadStatus(sentIntentIds, user) : Object.create(null);
    const updated = await db.withRead(async (q) => {
      const access = await rules.loadProjectAccess(q, pid, user, accessOpts());
      rules.assertVisible(access);
      return loadInitiationState(q, pid, access, liveMap);
    });
    const summaryTargets = targetUserId !== null
      ? updated.recipients.filter((r) => r.user_id === targetUserId)
      : updated.recipients;
    const summary = { queried: sentIntentIds.length, read: 0, unread: 0, unqueryable: 0, not_sent: 0, failed: 0 };
    for (const r of summaryTargets) {
      if (r.read_status === 'read') summary.read += 1;
      else if (r.read_status === 'unread') summary.unread += 1;
      else if (r.notify_status === 'not_sent') summary.not_sent += 1;
      else if (r.notify_status === 'failed') summary.failed += 1;
      else summary.unqueryable += 1;
    }
    res.json({ ...updated, target_user_id: targetUserId, summary });
  }));

  return { router };
}

module.exports = { createInitiationNotifyRoutes };

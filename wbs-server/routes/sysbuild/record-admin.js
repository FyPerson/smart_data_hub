'use strict';
// 平台管理员整理记录：移除登记 / 任务 / 意见、作废意见（2026-12-08 用户定）。
//   移除 = 在被移除对象上记一条 record_removed 事件（payload 带标题与原因），对象此后在所有读取处按不存在处理（removals.js 提供统一片段），
//   全部记录里只留这一条痕（标题、原编号、原因）。意见作废 = 记一条 opinion_voided 事件，意见仍可见、标已作废，不能再办理（rules OPINION_VOID_GATED），不进待办与未结统计。
//   两者都要求带页面所见的标题（expected_title）；对象有在途的发送意图一律记为「无需发送」，不再外发。
//   引用阻断：意见已生成未移除的任务、删减审批进行中、已计入范围调整记录时不能移除或作废（409，说明原因）。

const express = require('express');
const rules = require('./rules');
const removals = require('./removals');
const intentSkip = require('./intent-skip');
const { makeError } = require('./db');
const { writeEvent } = require('./events');
const { operatorNameOf } = require('./confirm-core');
const { readId, readText } = require('./membership-people');
const work = require('./work-core');

const REASON_MAX = 500;
const PATH_TYPES = Object.freeze({ entries: 'entry', tasks: 'work_task', opinions: 'opinion' });
const TYPE_LABEL = Object.freeze({ entry: '登记', work_task: '任务', opinion: '意见' });

function createRecordAdminRoutes({ db, logger, readonlyIds, writeRoles }) {
  const router = express.Router();
  const accessOptions = { readonlyIds, writeRoles };
  const { invalid, invalidState } = work;
  function sendError(res, error) {
    if (Number.isInteger(error.status) && error.status >= 400 && error.status < 500) {
      const response = { code: error.code, message: error.message };
      if (error.field) response.field = error.field;
      return res.status(error.status).json(response);
    }
    logger.error('[sysbuild/record-admin]', error);
    return res.status(500).json({ code: 'SYSBUILD_INTERNAL', message: '内部错误' });
  }
  const json = express.json({ limit: '16kb' });
  const parseJson = (req, res, next) => json(req, res, (error) => (error ? sendError(res, invalid('请求体须为有效 JSON', 'body')) : next()));
  const handle = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((error) => sendError(res, error));

  function readInput(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('请求体须为对象', 'body');
    work.onlyFields(body, ['reason', 'expected_title']);
    if (!Object.hasOwn(body, 'expected_title')) throw invalid('须带页面所见的标题（expected_title）', 'expected_title');
    if (body.expected_title !== null && typeof body.expected_title !== 'string') throw invalid('页面所见的标题格式不对', 'expected_title');
    return { reason: readText(body.reason, 'reason', '原因', REASON_MAX), expectedTitle: body.expected_title };
  }
  // 读对象：已移除的按不存在（404）；项目须可见。返回 { row, identity }
  async function loadTarget(q, type, id, user) {
    const table = removals.TABLE_OF[type];
    const row = await q.get(`SELECT * FROM ${table} WHERE id = ?${removals.notRemovedSql(table, type)}`, [id]);
    if (!row) throw rules.notFound();
    const access = await rules.loadProjectAccess(q, row.project_id, user, accessOptions);
    rules.assertVisible(access);
    const identity = await rules.completeIdentity(q, access, user);
    return { row, identity };
  }
  const titleOf = (type, row) => (typeof row.title === 'string' && row.title.trim() !== '' ? row.title : `${TYPE_LABEL[type]} #${row.id}`);
  // 意见的引用阻断（移除与作废共用）；没有阻断返回 null
  async function opinionBlocker(q, opinion) {
    const task = await q.get(`SELECT id FROM sysbuild_tasks WHERE project_id = ? AND source_opinion_id = ?${removals.notRemovedSql('sysbuild_tasks', 'work_task')}`, [opinion.project_id, opinion.id]);
    if (task) return `这条意见已生成任务 #${task.id}，请先移除该任务`;
    if (opinion.status === 'cut_approval') return '这条意见的删减审批进行中，请先撤回删减';
    if (opinion.adjustment_version_id !== null) return '这条意见已计入范围调整记录，不能移除或作废';
    return null;
  }
  // 对象的在途发送意图（待发送 / 失败）一律记为无需发送，并留一条发送尝试事件（intent-skip.js，与 notify.js 记跳过同一写法）
  async function skipOpenIntents(q, user, projectId, type, id, why) {
    const refs = [];
    if (type === 'work_task') {
      refs.push(['work_task', [id]]);
      const subs = await q.all("SELECT id FROM sysbuild_events WHERE project_id = ? AND object_type = 'work_task' AND object_id = ? AND event_type = 'work_task_review_submitted'", [projectId, id]);
      refs.push(['task_review_submission', subs.map((r) => r.id)]);
    } else if (type === 'opinion') {
      refs.push(['opinion', [id]]);
      const cuts = await q.all('SELECT id FROM sysbuild_cut_approvals WHERE project_id = ? AND opinion_id = ?', [projectId, id]);
      refs.push(['cut_approval', cuts.map((r) => r.id)]);
    }
    let skipped = 0;
    for (const [refType, ids] of refs) {
      for (const refId of ids) skipped += await intentSkip.skipIntents(q, user, projectId, await intentSkip.openIntentsOf(q, projectId, refType, refId), why);
    }
    return skipped;
  }

  router.post('/sysbuild/:kind(entries|tasks|opinions)/:id/remove', parseJson, handle(async (req, res) => {
    const type = PATH_TYPES[req.params.kind];
    const id = readId(req.params.id, 'id', TYPE_LABEL[type]);
    const input = readInput(req.body);
    const user = req.user;
    const out = await db.withWriteTxn(async (q) => {
      const { row, identity } = await loadTarget(q, type, id, user);
      const blocker = type === 'opinion' ? await opinionBlocker(q, row) : null;
      rules.assertOp('record_remove', identity, identity.project, { removed: false, blocker });
      if ((row.title ?? null) !== input.expectedTitle) throw invalidState(`这条${TYPE_LABEL[type]}已被修改，请刷新后再操作`, 'expected_title');
      const title = titleOf(type, row);
      const skipped = await skipOpenIntents(q, user, row.project_id, type, id, `${TYPE_LABEL[type]}已被平台管理员移除`);
      const ev = await writeEvent(q, {
        projectId: row.project_id, objectType: type, objectId: id, eventType: removals.REMOVED,
        payload: { object_type: type, object_id: id, title, reason: input.reason, node_id: row.node_id ?? null, skipped_intents: skipped, by_super_admin: true },
        operatorId: Number(user.id), operatorName: operatorNameOf(user),
      });
      return { removed: { object_type: type, object_id: id, project_id: row.project_id, node_id: row.node_id ?? null, event_id: ev.lastID } };
    });
    res.json(out);
  }));

  router.post('/sysbuild/opinions/:id/void', parseJson, handle(async (req, res) => {
    const id = readId(req.params.id, 'id', '意见');
    const input = readInput(req.body);
    const user = req.user;
    const out = await db.withWriteTxn(async (q) => {
      const { row, identity } = await loadTarget(q, 'opinion', id, user);
      const voided = !!(await removals.voidOf(q, id)); // 已作废：rules opinion_void 拒绝（409）
      const blocker = await opinionBlocker(q, row);
      rules.assertOp('opinion_void', identity, identity.project, { removed: false, voided, blocker });
      if ((row.title ?? null) !== input.expectedTitle) throw invalidState('这条意见已被修改，请刷新后再操作', 'expected_title');
      const skipped = await skipOpenIntents(q, user, row.project_id, 'opinion', id, '意见已被平台管理员作废');
      const ev = await writeEvent(q, {
        projectId: row.project_id, objectType: 'opinion', objectId: id, eventType: removals.VOIDED,
        payload: { reason: input.reason, title: titleOf('opinion', row), status_at_void: row.status, skipped_intents: skipped, by_super_admin: true },
        operatorId: Number(user.id), operatorName: operatorNameOf(user),
      });
      return { voided: { object_id: id, project_id: row.project_id, event_id: ev.lastID } };
    });
    res.json(out);
  }));

  return { router };
}

module.exports = { createRecordAdminRoutes };

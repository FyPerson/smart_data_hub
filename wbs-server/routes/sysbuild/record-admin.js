'use strict';
// 平台管理员通过移除事件整理登记和任务，对象的待发通知一并取消。
const express = require('express');
const rules = require('./rules');
const removals = require('./removals');
const intentSkip = require('./intent-skip');
const { makeError } = require('./db');
const { writeEvent } = require('./events');
const { operatorNameOf } = require('./confirm-core');
const { readId, readText } = require('./membership-people');
const work = require('./work-core');
const { taskRemovalBlocker } = require('./task-facts');

const REASON_MAX = 500;
const PATH_TYPES = Object.freeze({ entries: 'entry', tasks: 'work_task' });
const TYPE_LABEL = Object.freeze({ entry: '登记', work_task: '任务' });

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

  function readInput(body, type) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('请求体须为对象', 'body');
    work.onlyFields(body, type === 'work_task' ? ['reason','expected_title','expected_rev'] : ['reason','expected_title']);
    if (type === 'work_task' && (!Number.isSafeInteger(body.expected_rev) || body.expected_rev < 1)) throw invalid('请带上页面所见的任务版本','expected_rev');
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
  // 对象的在途发送意图（待发送 / 失败）一律记为无需发送，并留一条发送尝试事件（intent-skip.js，与 notify.js 记跳过同一写法）
  async function skipOpenIntents(q, user, projectId, type, id, why) {
    const refs = [];
    if (type === 'work_task') {
      refs.push(['work_task', [id]]);
      const subs = await q.all("SELECT id FROM sysbuild_events WHERE project_id = ? AND object_type = 'work_task' AND object_id = ? AND event_type = 'work_task_review_submitted'", [projectId, id]);
      refs.push(['task_review_submission', subs.map((r) => r.id)]);
      const rounds = await q.all('SELECT id FROM sysbuild_task_confirm_rounds WHERE project_id=? AND task_id=?',[projectId,id]);
      refs.push(['task_confirm_round',rounds.map(r => r.id)]);
    }
    let skipped = 0;
    for (const [refType, ids] of refs) {
      for (const refId of ids) skipped += await intentSkip.skipIntents(q, user, projectId, await intentSkip.openIntentsOf(q, projectId, refType, refId), why);
    }
    return skipped;
  }

  router.post('/sysbuild/:kind(entries|tasks)/:id/remove', parseJson, handle(async (req, res) => {
    const type = PATH_TYPES[req.params.kind];
    const id = readId(req.params.id, 'id', TYPE_LABEL[type]);
    const input = readInput(req.body,type);
    const user = req.user;
    const out = await db.withWriteTxn(async (q) => {
      const { row, identity } = await loadTarget(q, type, id, user);
      const blocker = type === 'work_task' ? await taskRemovalBlocker(q,row) : null;
      rules.assertOp('record_remove', identity, identity.project, { removed: false, blocker });
      if ((row.title ?? null) !== input.expectedTitle) throw invalidState(`这条${TYPE_LABEL[type]}已被修改，请刷新后再操作`, 'expected_title');
      const title = titleOf(type, row);
      if (type === 'work_task') {
        const changed = await q.run("UPDATE sysbuild_tasks SET rev = rev + 1, updated_at = datetime('now','localtime') WHERE id = ? AND rev = ? AND handle_status = ?",[id,req.body.expected_rev,row.handle_status]);
        const stored = await q.get('SELECT rev FROM sysbuild_tasks WHERE id=?',[id]);
        if (changed.changes !== 1 || stored?.rev !== req.body.expected_rev+1) throw invalidState('任务已变化，请刷新后再移除','expected_rev');
      }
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

  return { router };
}

module.exports = { createRecordAdminRoutes };

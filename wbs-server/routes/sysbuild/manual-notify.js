'use strict';

const rules = require('./rules');
const { makeError } = require('./db');
const { currentDemandLeaderUser } = require('./confirm-core');
const { PURPOSES, REF_TYPES, LEADER_CONFIRMATION_SUBJECTS, RESEND_PENDING_MINUTES, enqueueSendIntent } = require('./notify-core');

const OPERATIONS = {
  notify: 'confirm_manual_notify',
  notify_leader: 'confirm_manual_notify',
  notify_objection: 'notify_objection_pm',
  schedule: 'schedule_manual_notify',
};

function invalid(field, text) {
  return Object.assign(makeError(400, 'SYSBUILD_INVALID_INPUT', text), { field });
}
function parseRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('body', '请求体必须是对象');
  for (const key of Object.keys(body)) {
    if (!['user_id', 'force_resend'].includes(key)) throw invalid(key, '不支持的字段 ' + key);
  }
  const userId = body.user_id === undefined ? null : rules.parseId(body.user_id);
  if (body.user_id !== undefined && !userId) throw invalid('user_id', '请选择有效的收件人');
  if (body.force_resend !== undefined && typeof body.force_resend !== 'boolean') throw invalid('force_resend', '重复发送标记必须为布尔值');
  return { userId, force: body.force_resend === true };
}

async function loadScope(q, id, schedule, user, accessOpts) {
  const row = schedule
    ? await q.get(
      `SELECT n.id, n.project_id, n.kind, n.ref_type, n.ref_id, m.user_id AS recipient
         FROM sysbuild_notices n LEFT JOIN sysbuild_members m ON m.id=n.recipient_member_id AND m.project_id=n.project_id
        WHERE n.id=?`, [id])
    : await q.get(
      `SELECT r.id, r.rev_no, r.status, t.project_id, t.object_type, t.object_id, t.object_version_id,
          p.type AS package_type, m.user_id AS confirmer, c.actor_user_id AS actor, c.decision,
          (SELECT MAX(r2.rev_no) FROM sysbuild_confirm_task_revisions r2 WHERE r2.task_id=t.id) AS latest
         FROM sysbuild_confirm_task_revisions r JOIN sysbuild_confirm_tasks t ON t.id=r.task_id
         LEFT JOIN sysbuild_members m ON m.id=r.required_member_id AND m.project_id=t.project_id
         LEFT JOIN sysbuild_packages p ON t.object_type='package_version' AND p.id=t.object_id AND p.project_id=t.project_id
         LEFT JOIN sysbuild_confirmations c ON c.task_revision_id=r.id
        WHERE r.id=?`, [id]
    );
  if (!row) throw rules.notFound();
  const access = await rules.loadProjectAccess(q, row.project_id, user, accessOpts());
  rules.assertVisible(access);
  if (schedule && !(access.isPm || access.isAdmin || row.recipient === Number(user.id))) throw rules.notFound();
  return { row, access, uid: Number(user.id) };
}

function targetFor(kind, row, uid) {
  let blocker = null;
  if (kind === 'schedule') {
    if (row.kind !== 'schedule_change') blocker = '这条知会并非改期知会';
  } else if (row.object_type !== 'package_version' || !row.package_type || row.rev_no !== row.latest) {
    blocker = '确认修订已变更，请刷新';
  } else if (kind === 'notify' && row.status !== 'pending') {
    blocker = '本修订已结束确认';
  } else if (kind === 'notify_leader' && !Object.hasOwn(LEADER_CONFIRMATION_SUBJECTS, row.package_type)) {
    blocker = '本类确认没有领导知悉';
  } else if (kind === 'notify_objection' && !['objected','rejected'].includes(row.status)) {
    blocker = '当前修订没有待告知的异议或不认可';
  }
  return { isDecisionActor: row.actor === uid && ['object','reject'].includes(row.decision), blocker };
}

async function candidates(q, kind, scope) {
  const { row, access } = scope;
  if (kind === 'notify_objection') {
    return [{ ref_id:row.id, ref_type:REF_TYPES.REVISION, purpose:PURPOSES.DECISION_OBJECTED, user_id:access.project.pm_user_id }];
  }
  if (kind === 'schedule') {
    const notices = await q.all(
      `SELECT n.id, m.user_id FROM sysbuild_notices n LEFT JOIN sysbuild_members m ON m.id=n.recipient_member_id AND m.project_id=n.project_id
        WHERE n.project_id=? AND n.kind=? AND n.ref_type=? AND n.ref_id=? ORDER BY n.id`,
      [row.project_id, row.kind, row.ref_type, row.ref_id]
    );
    return notices.map(n => ({ ref_id:n.id, ref_type:REF_TYPES.NOTICE, purpose:PURPOSES.SCHEDULE_NOTICE, user_id:n.user_id }));
  }
  const revisions = await q.all(
    `SELECT r.id, r.rev_no, r.status, t.party_id, m.user_id, first.id AS first_id, original.user_id AS original_user_id
       FROM sysbuild_confirm_tasks t JOIN sysbuild_confirm_task_revisions r ON r.id=(
         SELECT id FROM sysbuild_confirm_task_revisions last WHERE last.task_id=t.id ORDER BY rev_no DESC LIMIT 1)
       JOIN sysbuild_confirm_task_revisions first ON first.task_id=t.id AND first.rev_no=1
       LEFT JOIN sysbuild_members original ON original.id=first.required_member_id AND original.project_id=t.project_id
       LEFT JOIN sysbuild_members m ON m.id=r.required_member_id AND m.project_id=t.project_id
      WHERE t.project_id=? AND t.object_type=? AND t.object_id=? AND t.object_version_id=? AND t.purpose='package_confirm' ORDER BY t.id`,
    [row.project_id,row.object_type,row.object_id,row.object_version_id]
  );
  if (kind === 'notify') {
    return revisions.filter(r=>r.status === 'pending').map(r=>({
      ref_id:r.id, ref_type:REF_TYPES.REVISION, purpose:r.rev_no === 1 ? PURPOSES.CONFIRM_REQUEST : PURPOSES.CONFIRM_REISSUE, user_id:r.user_id,
    }));
  }
  const recipients = [];
  // 领导知悉引用本次提交的首修订；本次提交的确认人已经有自己的确认入口。
  const confirmers = new Set(revisions.map(r => r.original_user_id));
  const seen = new Set();
  for (const r of revisions) {
    const leader = await currentDemandLeaderUser(q,row.project_id,r.party_id);
    if (leader === null || confirmers.has(leader) || seen.has(leader)) continue;
    recipients.push({ ref_id:r.first_id, ref_type:REF_TYPES.REVISION, purpose:PURPOSES.LEADER_CONFIRMATION_NOTICE, user_id:leader });
    seen.add(leader);
  }
  return recipients;
}

async function recipientState(q, scope, recipient, notifier) {
  const account = recipient.user_id === null ? null : await q.get(
    'SELECT id, role, status, username, display_name FROM users WHERE id=?', [recipient.user_id]);
  const intent = { project_id:scope.row.project_id, purpose:recipient.purpose, ref_type:recipient.ref_type, ref_id:recipient.ref_id, recipient_user_id:recipient.user_id };
  const stale = account ? (await notifier.describeRef(q,intent,account)).skip : '收件人已无平台账号';
  const history = await q.all(
    `SELECT id, status, last_error, attempts, updated_at,
            CASE WHEN status='pending' AND created_at > datetime('now','localtime',?) THEN 1 ELSE 0 END AS in_flight
       FROM sysbuild_send_intents WHERE project_id=? AND purpose=? AND ref_type=? AND ref_id=? AND recipient_user_id=? ORDER BY id DESC`,
    ['-' + RESEND_PENDING_MINUTES + ' minutes',intent.project_id,intent.purpose,intent.ref_type,intent.ref_id,intent.recipient_user_id]
  );
  const delivered = history.filter(h=>h.status === 'sent' && !String(h.last_error || '').startsWith('无需发送：'));
  const last = history[0];
  const skipped = last?.status === 'sent' && String(last.last_error || '').startsWith('无需发送：');
  return { ...recipient, name:account?.display_name || account?.username || null, stale:stale || null,
    in_flight:history.some(h=>h.in_flight === 1), sent_count:delivered.length, last_sent_at:delivered[0]?.updated_at || null,
    status:skipped ? 'skipped' : last?.status || 'not_sent', last_error:last?.last_error || null,
    reusable_id:last && ['pending','failed'].includes(last.status) ? last.id : null };
}

async function enqueueManualProjectIntent(q, projectId, item) {
  return enqueueSendIntent(q, {
    projectId, purpose:item.purpose, refType:item.ref_type, refId:item.ref_id, recipientUserId:item.user_id, manual:true,
  });
}

function registerManualNotifications({router, db, notifier, accessOpts, parseJsonBody, handle}) {
  async function states(q, kind, scope) {
    const rows = [];
    for (const person of await candidates(q,kind,scope)) {
      if (person.user_id !== scope.uid) rows.push(await recipientState(q,scope,person,notifier));
    }
    return rows;
  }
  function read(schedule) {
    return handle(async (req,res)=>{
      const id=rules.parseId(req.params.id);
      if (!id) throw invalid('id','记录编号不合法');
      const data = await db.withRead(async q=>{
        const scope=await loadScope(q,id,schedule,req.user,accessOpts);
        const actions={}, notifications={};
        for (const kind of schedule ? ['schedule'] : ['notify','notify_leader','notify_objection']) {
          const allowed=rules.opAllowed(OPERATIONS[kind],scope.access,scope.access.project,targetFor(kind,scope.row,scope.uid));
          const recipients=allowed ? await states(q,kind,scope) : [];
          actions[kind]=recipients.some(r=>!r.stale);
          notifications[kind]=recipients.map(({reusable_id,...row})=>row);
        }
        return { actions, notifications };
      });
      res.json(data);
    });
  }
  function write(kind) {
    return handle(async (req,res)=>{
      const id=rules.parseId(req.params.id);
      if (!id) throw invalid('id','记录编号不合法');
      const input=parseRequest(req.body ?? {});
      const rows=await db.withWriteTxn(async q=>{
        const scope=await loadScope(q,id,kind==='schedule',req.user,accessOpts);
        rules.assertOp(OPERATIONS[kind],scope.access,scope.access.project,targetFor(kind,scope.row,scope.uid));
        const available=await states(q,kind,scope);
        const targets=input.userId===null ? available : available.filter(r=>r.user_id===input.userId);
        if (!targets.length) throw makeError(409,'SYSBUILD_STATE','当前没有可通知的收件人');
        const result=[];
        for (const r of targets) {
          const item={user_id:r.user_id, ref_id:r.ref_id};
          if (r.stale) result.push({...item,outcome:'recipient_changed',reason:r.stale});
          else if (r.in_flight) result.push({...item,outcome:'in_flight'});
          else if (!input.force && r.sent_count) result.push({...item,outcome:'already_sent'});
          else result.push({...item,intent_id:r.reusable_id || await enqueueManualProjectIntent(q,scope.row.project_id,r)});
        }
        if (result.every(r=>r.outcome==='already_sent')) throw makeError(409,'SYSBUILD_ALREADY_NOTIFIED','已通知过收件人，请确认是否再次提醒');
        if (result.every(r=>r.outcome==='in_flight')) throw makeError(409,'SYSBUILD_STATE','通知正在发送，请稍后刷新');
        if (result.every(r=>r.outcome==='recipient_changed')) throw makeError(409,'SYSBUILD_STATE','当前收件人资格已变化，请刷新');
        return result;
      });
      const summary={sent:0,failed:0,skipped:0,already_sent:0,in_flight:0,conflict:0,recipient_changed:0,gone:0};
      for (const r of rows) {
        if (r.intent_id) Object.assign(r,await notifier.deliverIntent(r.intent_id,{operator:req.user,via:'manual'}));
        summary[r.outcome]=(summary[r.outcome] || 0)+1;
      }
      res.json({summary,results:rows});
    });
  }
  router.get('/sysbuild/confirm-revisions/:id/notifications',read(false));
  router.get('/sysbuild/notices/:id/notifications',read(true));
  router.post('/sysbuild/confirm-revisions/:id/notify',parseJsonBody,write('notify'));
  router.post('/sysbuild/confirm-revisions/:id/notify-leader',parseJsonBody,write('notify_leader'));
  router.post('/sysbuild/confirm-revisions/:id/notify-objection',parseJsonBody,write('notify_objection'));
  router.post('/sysbuild/notices/:id/notify',parseJsonBody,write('schedule'));
}
module.exports = { registerManualNotifications };

'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');

function defineManualNotifyCases({ test, U, api, sqlGet, sqlAll, sqlRun, confirm: H, getKit }) {
  const post = (uid, url, body = {}) => api(uid, 'POST', '/sysbuild' + url, body);
  const get = (uid, url) => api(uid, 'GET', '/sysbuild' + url);
  async function checked(request, status = 200) {
    const response = await request;
    assert.equal(response.status, status, response.text);
    return response.body;
  }
  async function twoDepartments() {
    const pid = await H.newProject('inhouse');
    await H.seedParty(pid, '甲部门', U.own, U.del);
    await H.seedParty(pid, '乙部门', U.m2, U.x3);
    return pid;
  }
  async function withRecipients(fn) {
    const saved = [];
    const kit = getKit?.();
    kit?.ding.reset();
    try {
      for (const uid of [U.pm, U.own, U.del, U.m2, U.x3]) {
        saved.push(await sqlGet('SELECT id, phone, dingtalk_user_id FROM users WHERE id=?', [uid]));
        await sqlRun('UPDATE users SET dingtalk_user_id=? WHERE id=?', ['ding-u' + uid, uid]);
      }
      await fn();
    } finally {
      for (const row of saved) await sqlRun('UPDATE users SET dingtalk_user_id=?, phone=? WHERE id=?', [row.dingtalk_user_id, row.phone, row.id]);
      kit?.ding.reset();
    }
  }
  async function quiet(pid, label, operation) {
    const count = () => sqlGet('SELECT COUNT(*) AS n FROM sysbuild_send_intents WHERE project_id=?', [pid]);
    const kit = getKit?.();
    if (kit) await kit.notifier.whenIdle();
    const before = (await count()).n;
    const sent = kit?.ding.sends().length;
    const result = await operation();
    if (kit) {
      await kit.notifier.whenIdle();
      assert.equal(kit.ding.sends().length, sent, label + ' 不向钉钉替身发送消息');
    }
    assert.equal((await count()).n, before, label + ' 不增加发送意图');
    return result;
  }

  test('U4 立项全员首次手动发送：两条确认修订和两个知会收件人各收到一次', () => withRecipients(async () => {
    const pid = await twoDepartments();
    const node = await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='p_initiation'", [pid]);
    const attachment = await H.stageAtt(pid, U.pm, 'a');
    const basis = await checked(post(U.pm, '/nodes/' + node.id + '/materials/initiation-basis/versions', {
      body:'立项批复', attachment_ids:[attachment],
    }), 201);
    const all = await checked(post(U.pm, '/projects/' + pid + '/initiation/notify', { basis_version_id:basis.version.id }));
    const rows = await sqlAll('SELECT purpose, recipient_user_id AS uid, ref_id, status FROM sysbuild_send_intents WHERE project_id=? ORDER BY id', [pid]);
    const confirmations = rows.filter(r => r.purpose === 'confirm_request');
    const recipients = rows.filter(r => r.purpose === 'initiation_notice');
    assert.deepEqual(confirmations.map(r => r.uid).sort(), [U.own,U.m2].sort());
    assert.deepEqual(recipients.map(r => r.uid).sort(), [U.del,U.x3].sort());
    const tasks = await H.tasksOf(all.package_version.id);
    for (const task of tasks) assert.ok(confirmations.some(r => r.ref_id === task.rev_id && r.uid === task.user_id));
    assert.equal(all.summary.sent,4);
    assert.ok(rows.every(r => r.status === 'sent'));
  }));

  test('U4 A1–A4 与 K19：提交、改发、决定零新增，手动催办防重、逐人部分成功及实际决定人通知', () => withRecipients(async () => {
    const pid = await twoDepartments();
    const kit = getKit?.();
    if (kit) {
      // 拒绝未声明手动的调用，同时回滚同笔事务已经写入的业务事实。
      const notifyCore = require(path.join(path.dirname(kit.modulePath()), 'notify-core.js'));
      const goal = () => sqlGet('SELECT goal FROM sysbuild_projects WHERE id=?', [pid]);
      const before = await goal();
      await assert.rejects(() => kit.db.withWriteTxn(async q => {
        await q.run('UPDATE sysbuild_projects SET goal=? WHERE id=?', ['测试自动意图回滚',pid]);
        await notifyCore.enqueueSendIntent(q, { projectId:pid, purpose:'confirm_request', refType:'confirm_revision', refId:1, recipientUserId:U.del });
      }), { code:'SYSBUILD_INTERNAL' });
      assert.deepEqual(await goal(), before);
    }
    await H.seedDevParty(pid);
    await quiet(pid, '立项包提交及确认', () => H.produceEffectiveInitiation(pid));
    const pkg = await H.mkPackage(pid,'overall');
    const version = await H.mkPreparedVersion(pkg);
    await H.planAllNodes(pid);
    await quiet(pid, '范围提交', () => checked(post(U.pm,'/package-versions/' + version + '/submit')));
    const task = (await H.tasksOf(version)).find(t => t.user_id === U.del);
    const rev = '/confirm-revisions/' + task.rev_id;
    const panel = await checked(get(U.pm,rev + '/notifications'));
    assert.equal(panel.actions.notify,true);
    assert.equal(panel.actions.notify_leader,true);
    await checked(post(U.own,rev + '/notify'),403);
    assert.equal((await checked(post(U.pm,rev + '/notify',{user_id:U.del}))).summary.sent,1);
    assert.equal((await checked(post(U.pm,rev + '/notify',{user_id:U.del}),409)).code,'SYSBUILD_ALREADY_NOTIFIED');
    assert.equal((await checked(post(U.pm,rev + '/notify',{user_id:U.del,force_resend:true}))).summary.sent,1);
    // 乙方暂缺外部地址；同一批次仍可完成甲方发送。
    await sqlRun('UPDATE users SET dingtalk_user_id=NULL, phone=NULL WHERE id=?', [U.x3]);
    const batch = await checked(post(U.pm,rev + '/notify',{force_resend:true}));
    assert.equal(batch.results.find(r=>r.user_id===U.del).outcome,'sent');
    assert.equal(batch.results.find(r=>r.user_id===U.x3).outcome,'failed');
    assert.equal((await checked(post(U.pm,rev + '/notify-leader'))).summary.sent,2);
    const reissue = await quiet(pid, '确认改发', () => checked(post(U.pm,'/confirm-tasks/' + task.task_id + '/reissue',{reason:'再次核对'})));
    const current = '/confirm-revisions/' + reissue.revision.id;
    await checked(post(U.pm,rev + '/notify'),409);
    assert.equal((await checked(post(U.pm,current + '/notify',{user_id:U.del}))).summary.sent,1);
    const reissued = await sqlGet("SELECT ref_id,recipient_user_id FROM sysbuild_send_intents WHERE purpose='confirm_reissue' AND project_id=?", [pid]);
    assert.deepEqual({...reissued},{ref_id:reissue.revision.id,recipient_user_id:U.del});
    await quiet(pid,'确认异议',() => checked(H.openAndDecide(U.del,task.task_id,'object')));
    await checked(post(U.pm,current + '/notify-objection'),403);
    assert.equal((await checked(post(U.del,current + '/notify-objection'))).summary.sent,1);
  }));

  test('U4 A5 与 K19：里程碑改期保留站内知会与关联事项，PM 手动通知两个需求部门负责人', () => withRecipients(async () => {
    const pid = await twoDepartments();
    await H.produceEffectiveOverall(pid);
    const mile = await sqlGet('SELECT id FROM sysbuild_nodes WHERE project_id=? AND is_golive_milestone=1', [pid]);
    const planned = await sqlGet("SELECT planned_start, planned_end FROM sysbuild_node_schedule_records WHERE node_id=? AND kind IN ('baseline','plan_change') ORDER BY id DESC LIMIT 1",[mile.id]);
    const end = new Date(planned.planned_end + 'T12:00:00Z');
    end.setUTCDate(end.getUTCDate() + 5);
    async function openDev(projectId) {
      const dev = await sqlGet("SELECT id,status FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'", [projectId]);
      if (dev.status === 'not_started') await checked(post(U.pm, '/nodes/' + dev.id + '/start'));
      return dev.id;
    }
    const task = async (dev,title) => (await checked(post(U.pm,'/nodes/' + dev + '/tasks',{ title }),201)).task.id;
    const localDev = await openDev(pid);
    const first = await task(localDev,'第一次调整依据');
    const second = await task(localDev,'第二次调整依据');
    const foreign = await task(await openDev(await H.newProject('inhouse')),'其他项目调整依据');
    const schedule = '/nodes/' + mile.id + '/schedule';
    const proposal = {
      kind:'plan', planned_start:planned.planned_start, planned_end:end.toISOString().slice(0,10), reason:'验证日期调整',
    };
    const cross = await quiet(pid,'拒绝跨项目关联',() => checked(post(U.pm,schedule,{...proposal,related_task_ids:[first,foreign]}),400));
    assert.equal(cross.field,'related_task_ids');
    const originalOrder = [second,first];
    const change = await quiet(pid,'改期',() => checked(post(U.pm,schedule,{...proposal,related_task_ids:originalOrder}),201));
    const notices = await sqlAll('SELECT id FROM sysbuild_notices WHERE project_id=? AND ref_id=? ORDER BY id',[pid,change.record_id]);
    assert.equal(notices.length,2);
    const event = await sqlGet("SELECT payload_json FROM sysbuild_events WHERE project_id=? AND object_type='node' AND object_id=? AND event_type='node_rescheduled' ORDER BY id DESC LIMIT 1", [pid,mile.id]);
    assert.deepEqual(JSON.parse(event.payload_json).related_task_ids,originalOrder);
    const scheduleView = await checked(get(U.pm,schedule));
    const record = scheduleView.records.find(r => r.id === change.record_id);
    assert.deepEqual(record.related_task_ids,originalOrder);
    assert.ok(notices.some(n => n.id === record.notice_id));
    const url = '/notices/' + record.notice_id;
    assert.equal((await checked(get(U.pm,url + '/notifications'))).actions.schedule,true);
    const batch = await checked(post(U.pm,url + '/notify'));
    assert.equal(batch.summary.sent,2);
    assert.deepEqual(batch.results.map(r=>r.user_id).sort(),[U.own,U.m2].sort());
    assert.deepEqual(batch.results.map(r=>r.ref_id).sort(),notices.map(n=>n.id).sort());
  }));
}
module.exports = { defineManualNotifyCases };

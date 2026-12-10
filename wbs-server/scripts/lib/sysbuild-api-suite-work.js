'use strict';

const assert = require('node:assert/strict');

const PROPOSE = 'U2 项目成员新增事项的阶段归属、项目可见性与附件绑定';
const PROXY = 'U2 事项影响由开发负责人登记，PM 代填须绑定真实截图';
const DISPOSE = 'U2 定性并发与当前范围账不改已确认版本';
const CUT = 'U3 范围缩减轮次按原名单、现任负责人及所见版本表态';
const CLOSE = 'B5.2 结项两处未结事项与并发';
const NOTICES = 'U4 事项待办与确认手动通知的归属';
const RETRY = 'U4 手动发送失败后补发与换人后旧意图失效';
const MANUAL_NOTIFY = 'B5.4 成员共建阶段任务与手动催办、催定性';
const COLLAB_AND_ARCHIVE = 'B5.5 固定测试地址、任务复核退回闭环与历史归档管理员独占锁';

function defineWorkCases({ test, U, api, upload, sqlAll, sqlGet, sqlRun, addParty, addMember, addAppointment, addDelegation, expectErr, getKit, skip, confirm: H }) {
  const get = (user, tail) => api(user, 'GET', '/sysbuild' + tail);
  const post = (user, tail, body = {}) => api(user, 'POST', '/sysbuild' + tail, body);
  const listPath = pid => '/projects/' + pid + '/tasks';
  const detailPath = id => '/tasks/' + id;
  const create = (uid, pid, extra = {}) => post(uid, listPath(pid), { title: '增加批次联调反馈', body: '记录联调结果。', ...extra });
  async function startDev(pid) {
    const node = (await get(U.pm, '/projects/' + pid + '/plan')).body.nodes.find(n => n.template_key === 'b_dev');
    assert.ok(node);
    if (node.status !== 'in_progress') {
      const start = await post(U.pm, '/nodes/' + node.id + (node.status === 'closed' ? '/reopen' : '/start'), node.status === 'closed' ? { reason:'继续办理阶段任务' } : {});
      assert.strictEqual(start.status, 200, start.text);
    }
    return node.id;
  }

  // 模拟页面每次重新读取所见版本，专门校验旧版本的用例自行固定 expected_rev。
  async function itemAction(uid, id, path, body = {}) {
    const viewed = await get(uid, detailPath(id));
    assert.strictEqual(viewed.status, 200, viewed.text);
    return post(uid, detailPath(id) + path, { expected_rev: viewed.body.task.rev, ...body });
  }
  const personName = async (id) => (await sqlGet('SELECT COALESCE(display_name, username) AS name FROM users WHERE id = ?', [id])).name;
  // 断言手动发送成功的用例先给收件人写钉钉号。进程内夹具建账号时已带 ding-u<id>；实例夹具用本地库快照里的真实账号，
  //   钉钉号有无取决于那份库（2026-12-02 本线库 14 人仅 1 人有），不写则「发送成功」断言随环境判红。
  async function seedDingIds() {
    for (const uid of [U.pm, U.own, U.del, U.m1, U.m2, U.x1, U.x2]) {
      await sqlRun('UPDATE users SET dingtalk_user_id = ? WHERE id = ?', ['ding-u' + uid, uid]);
    }
  }
  async function seedDev(pid) {
    const party = await addParty(pid, '开发组', 'dev');
    const leader = await addMember(pid, U.x1, { party });
    const responsible = await addMember(pid, U.x2, { party });
    const apt = await addAppointment(party, leader, 'active');
    const delegation = await addDelegation(party, responsible, apt, 'active');
    return { party, delegation, appointment: apt };
  }
  async function stageImage(projectId) {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP0sAAAAASUVORK5CYII=', 'base64');
    const form = new FormData();
    form.append('file', new Blob([png], { type: 'image/png' }), '开发意见截图.png');
    const response = await upload(U.pm, '/sysbuild/projects/' + projectId + '/attachments/stage', form);
    assert.strictEqual(response.status, 200, response.text);
    return response.body.attachment.id;
  }

  // 统一事项保留旧意见入口承载的项目可见性、阶段选择及附件归属。
  test(PROPOSE, async () => {
    const pid = await H.newProject();
    const member = await addMember(pid, U.m1);
    const nodes = (await get(U.pm, '/projects/' + pid + '/plan')).body.nodes;
    const dev = nodes.find(n => n.template_key === 'b_dev').id;
    for (const key of ['p_initiation', 'b_dev', 'p_closing']) {
      const stage = nodes.find(n => n.template_key === key);
      const started = await post(U.pm, '/nodes/' + stage.id + '/start');
      assert.strictEqual(started.status, 200, started.text);
    }
    expectErr(await create(U.ro, pid), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await create(U.admin, pid), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await create(U.out, pid), 404, 'SYSBUILD_NOT_FOUND');
    assert.strictEqual((await get(U.ro, listPath(pid))).body.actions.create, false);
    expectErr(await create(U.pm, pid, { node_id: dev }), 400, 'SYSBUILD_INVALID_INPUT');

    const other = await H.newProject();
    const foreignNode = (await get(U.pm, '/projects/' + other + '/plan')).body.nodes[0].id;
    expectErr(await get(U.pm, listPath(pid) + '?node=' + foreignNode), 404, 'SYSBUILD_NOT_FOUND');
    expectErr(await create(U.pm, pid, { assignee_user_id: U.out }), 400, 'SYSBUILD_INVALID_INPUT');
    const foreign = await H.stageAtt(other, U.pm, 'a');
    const rejected = await create(U.pm, pid, { attachment_ids: [foreign] });
    expectErr(rejected, 400, 'SYSBUILD_INVALID_INPUT');
    assert.strictEqual(rejected.body.field, 'attachment_ids');
    assert.strictEqual((await sqlGet('SELECT COUNT(*) AS n FROM sysbuild_tasks WHERE project_id=?', [pid])).n, 0);
    const att = await H.stageAtt(pid, U.m1, 'd');
    const res = await create(U.m1, pid, { attachment_ids: [att] });
    assert.strictEqual(res.status, 201, res.text);
    const task = res.body.task;
    assert.strictEqual(task.node_id, dev, '项目与批次阶段并行时，项目头部入口挂最后一个进行中的批次阶段');
    assert.strictEqual(task.created_by, U.m1);
    assert.deepStrictEqual(task.attachments.map(a => a.attachment_id), [att]);
    const binding = await sqlGet('SELECT owner_type,owner_id FROM sysbuild_attachment_bindings WHERE attachment_id=?', [att]);
    assert.deepStrictEqual([binding.owner_type, binding.owner_id], ['work_task', task.id]);
    expectErr(await get(U.out, detailPath(task.id)), 404, 'SYSBUILD_NOT_FOUND');
    const removed = await post(U.pm, '/members/' + member + '/remove', { reason: '该成员已调离项目' });
    assert.strictEqual(removed.status, 200, removed.text);
    expectErr(await create(U.m1, pid), 404, 'SYSBUILD_NOT_FOUND');
    assert.strictEqual((await post(U.admin, '/projects/' + pid + '/status', { to: 'paused', reason: '暂停期间仍可登记任务' })).status, 200);
    assert.strictEqual((await create(U.pm, pid)).status, 201);
    assert.strictEqual((await post(U.admin, '/projects/' + pid + '/status', { to: 'terminated', reason: '保留归档记录' })).status, 200);
    expectErr(await create(U.pm, pid), 409, 'SYSBUILD_PROJECT_READONLY');
  });

  test(PROXY, async () => {
    const pid = await H.newProject();
    await seedDev(pid);
    await startDev(pid);
    const created = await create(U.pm, pid);
    assert.strictEqual(created.status, 201, created.text);
    const task = created.body.task;
    const impact = (uid, rev, extra) => post(uid, detailPath(task.id) + '/impact', { expected_rev: rev, work_hours: 2.5, ...extra });
    const current = () => sqlGet('SELECT rev,work_hours,impact_by FROM sysbuild_tasks WHERE id=?', [task.id]);
    const before = await current();
    expectErr(await impact(U.x1, 1), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await impact(U.pm, 1), 400, 'SYSBUILD_EVIDENCE_REQUIRED');
    const textAtt = await H.stageAtt(pid, U.pm, 'a');
    expectErr(await impact(U.pm, 1, { attachment_ids: [textAtt] }), 400, 'SYSBUILD_EVIDENCE_REQUIRED');
    assert.strictEqual(await sqlGet('SELECT id FROM sysbuild_attachment_bindings WHERE attachment_id=?', [textAtt]), undefined);
    const other = await stageImage(await H.newProject());
    expectErr(await impact(U.pm, 1, { attachment_ids: [other] }), 400, 'SYSBUILD_INVALID_INPUT');
    assert.deepStrictEqual(await current(), before);
    const att = await stageImage(pid);
    const recorded = await impact(U.pm, 1, { attachment_ids: [att] });
    assert.strictEqual(recorded.status, 200, recorded.text);
    assert.strictEqual(recorded.body.task.work_hours, 2.5);
    const binding = await sqlGet('SELECT owner_type,owner_id FROM sysbuild_attachment_bindings WHERE attachment_id=?', [att]);
    assert.deepStrictEqual([binding.owner_type, binding.owner_id], ['task_impact', task.id]);
    assert.strictEqual((await get(U.pm, '/attachments/' + att)).body.attachment.actions.delete, false);
    const deniedDelete = await post(U.pm, '/attachments/' + att + '/delete');
    expectErr(deniedDelete, 409, 'SYSBUILD_STATE');
    assert.match(deniedDelete.body.message, /事项影响评估/);
    const parallel = await Promise.all([impact(U.x2, 2, { work_hours: 0 }), impact(U.x2, 2, { work_hours: 0 })]);
    assert.deepStrictEqual(parallel.map(r => r.status).sort(), [200,409]);
    const latest = await current();
    assert.deepStrictEqual([latest.rev, latest.work_hours, latest.impact_by], [3,0,U.x2]);
    const events = await sqlAll("SELECT payload_json FROM sysbuild_events WHERE object_id=? AND object_type='work_task' AND event_type='task_impact_reported' ORDER BY id", [task.id]);
    assert.deepStrictEqual(events.map(r => JSON.parse(r.payload_json).by_proxy), [true,false]);

    const alone = await H.newProject();
    await startDev(alone);
    const empty = (await create(U.pm, alone)).body.task;
    const screenshot = await stageImage(alone);
    const proxy = await post(U.pm, detailPath(empty.id) + '/impact', { expected_rev: 1, work_hours: 4, attachment_ids: [screenshot] });
    assert.strictEqual(proxy.status, 200, proxy.text);
    assert.strictEqual(proxy.body.task.impact_by, U.pm);
  });

  test(DISPOSE, async () => {
    const pid = await H.newProject();
    await seedDev(pid);
    const { pv } = await H.produceEffectiveOverall(pid);
    await startDev(pid);
    const rangePath = '/package-versions/' + pv;
    const original = await get(U.pm, rangePath);
    const sheet = await get(U.pm, rangePath + '/confirmation-sheet');
    assert.strictEqual(sheet.status, 200, sheet.text);
    const task = (await create(U.pm, pid, { assignee_user_id: U.x2 })).body.task;
    const input = { expected_rev: 1, disposition: 'now', kind: 'feature', scope_impact: 'increase' };
    const classify = uid => post(uid, detailPath(task.id) + '/classify', input);
    expectErr(await classify(U.x2), 403, 'SYSBUILD_FORBIDDEN');
    const competing = await Promise.all([classify(U.pm), classify(U.pm)]);
    assert.deepStrictEqual(competing.map(r => r.status).sort(), [200,409]);
    const scope = (await get(U.pm, rangePath)).body;
    assert.deepStrictEqual(scope.snapshot_json, original.body.snapshot_json);
    assert.deepStrictEqual(scope.materials, original.body.materials);
    assert.deepStrictEqual(scope.scope_adjustments.map(r => r.task_id), [task.id]);
    assert.strictEqual((await get(U.pm, rangePath + '/confirmation-sheet')).text, sheet.text);
    expectErr(await post(U.x2, detailPath(task.id) + '/result', { expected_rev: 2, status: 'done' }), 403, 'SYSBUILD_FORBIDDEN');
    const stored = await sqlGet('SELECT handle_status,rev FROM sysbuild_tasks WHERE id=?', [task.id]);
    assert.deepStrictEqual([stored.handle_status,stored.rev], ['todo',2]);
    const close = await post(U.pm, detailPath(task.id) + '/classify', { expected_rev: 2, disposition: 'next', kind: 'feature', scope_impact: 'increase' });
    assert.strictEqual(close.status, 200, close.text);
    assert.deepStrictEqual((await get(U.pm, rangePath)).body.scope_adjustments, []);
  });

  test(CUT, async () => {
    const pid = await H.newProject();
    await seedDev(pid);
    const firstDept = await H.seedParty(pid, '原需求部门甲', U.own, U.del);
    const secondDept = await H.seedParty(pid, '原需求部门乙', U.m1, U.m2);
    await startDev(pid);
    const classify = (id, rev = 1) => post(U.pm, detailPath(id) + '/classify', {
      expected_rev: rev, disposition: 'now', kind: 'improvement', scope_impact: 'decrease',
    });
    const proposeCut = async () => {
      const opened = await create(U.x1, pid);
      assert.strictEqual(opened.status, 201, opened.text);
      const response = await classify(opened.body.task.id);
      assert.strictEqual(response.status, 200, response.text);
      return response.body.task;
    };
    const newest = task => task.confirm_rounds.reduce((a, b) => a.round_no > b.round_no ? a : b);
    const decide = (uid, task, party, decision = 'agree', extra = {}) => {
      const rid = newest(task).id;
      return post(uid, '/task-confirm-rounds/' + rid + '/decide', {
        expected_rev: task.rev, party_id: party, decision, ...extra,
      });
    };

    const recorded = await proposeCut();
    assert.strictEqual(recorded.close_kind, 'scope_removed');
    assert.strictEqual(newest(recorded).status, 'recorded');
    const { pv } = await H.produceEffectiveOverall(pid);
    const laterDept = await H.seedParty(pid, '范围后新增部门', U.cand, U.cand2);
    const pending = await proposeCut();
    const round = newest(pending);
    assert.strictEqual(round.status, 'pending');
    assert.strictEqual(round.scope_version_id, pv);
    assert.deepStrictEqual(round.votes.map(v => v.party_id).sort((a,b) => a-b), [firstDept.party,secondDept.party].sort((a,b) => a-b));
    expectErr(await decide(U.pm, pending, firstDept.party), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await decide(U.own, pending, firstDept.party), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await decide(U.del, pending, secondDept.party), 403, 'SYSBUILD_FORBIDDEN');
    // 新增部门既不在本轮名单，也不能替原部门表态。
    assert.ok(!round.votes.some(v => v.party_id === laterDept.party));
    expectErr(await decide(U.cand2, pending, firstDept.party), 403, 'SYSBUILD_FORBIDDEN');

    const firstVote = await decide(U.del, pending, firstDept.party);
    assert.strictEqual(firstVote.status, 200, firstVote.text);
    const waiting = firstVote.body.task;
    assert.strictEqual(newest(waiting).status, 'pending', '只收到一份同意时不能结束轮次');
    expectErr(await decide(U.m2, pending, secondDept.party), 409, 'SYSBUILD_STATE');
    const replaced = await api(U.pm, 'PUT', '/sysbuild/parties/' + secondDept.party + '/people', {
      leader_user_id: U.m1, representative_user_id: U.x3, expected_appointment_id: secondDept.apt,
      expected_delegation_id: secondDept.dlg, reason: '更换第二部门的当前负责人',
    });
    assert.strictEqual(replaced.status, 200, replaced.text);
    const updated = (await get(U.pm, detailPath(pending.id))).body.task;
    const remaining = newest(updated).votes.find(v => v.party_id === secondDept.party);
    assert.strictEqual(remaining.responsible_user_id, U.x3);
    expectErr(await decide(U.m2, updated, secondDept.party), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await decide(U.superAdmin, updated, secondDept.party, 'agree', { expected_delegation_id: secondDept.dlg }), 409, 'SYSBUILD_STATE');
    const finalVote = await decide(U.superAdmin, updated, secondDept.party, 'agree', { expected_delegation_id: remaining.responsible_delegation_id });
    assert.strictEqual(finalVote.status, 200, finalVote.text);
    const finished = finalVote.body.task;
    assert.strictEqual(finished.close_kind, 'scope_removed');
    assert.strictEqual(newest(finished).status, 'agreed');
    const storedVotes = await sqlAll('SELECT party_id, decided_by, delegation_id FROM sysbuild_task_confirm_votes WHERE round_id=? ORDER BY party_id', [round.id]);
    assert.deepStrictEqual(storedVotes.map(v => [v.party_id,v.decided_by,v.delegation_id]), [
      [firstDept.party,U.del,firstDept.dlg], [secondDept.party,U.superAdmin,remaining.responsible_delegation_id],
    ]);
    assert.deepStrictEqual((await get(U.pm, '/package-versions/' + pv)).body.scope_adjustments.map(r => r.task_id), [pending.id]);

    const opposed = await proposeCut();
    const objection = await decide(U.x3, opposed, secondDept.party, 'object', { text:'保留原范围' });
    assert.strictEqual(objection.status, 200, objection.text);
    assert.strictEqual(objection.body.task.disposition, null);
    assert.strictEqual(newest(objection.body.task).status, 'declined');
    const stale = await proposeCut();
    const first = await decide(U.del, stale, firstDept.party);
    assert.strictEqual(first.status, 200, first.text);
    await sqlRun("UPDATE sysbuild_package_versions SET status='superseded' WHERE id=?", [pv]);
    const superseded = await get(U.pm, '/package-versions/' + pv);
    assert.ok(!superseded.body.scope_adjustments?.length, '已被替代的版本不挂当前范围账');
    expectErr(await decide(U.x3, first.body.task, secondDept.party), 409, 'SYSBUILD_STATE');
    const staleVotes = await sqlAll('SELECT status FROM sysbuild_task_confirm_votes WHERE round_id=? ORDER BY party_id', [newest(stale).id]);
    assert.deepStrictEqual(staleVotes.map(v => v.status), ['agree','pending']);
    await sqlRun("UPDATE sysbuild_package_versions SET status='effective' WHERE id=?", [pv]);
    const withdrawn = await post(U.pm, detailPath(stale.id) + '/withdraw', { expected_rev: first.body.task.rev, reason:'名单核对后撤销' });
    assert.strictEqual(withdrawn.status, 200, withdrawn.text);
    assert.strictEqual(newest(withdrawn.body.task).status, 'voided');

    const loseRoster = (await create(U.x1, pid)).body.task;
    await sqlRun('DELETE FROM sysbuild_confirm_tasks WHERE project_id=? AND object_version_id=?', [pid,pv]);
    expectErr(await classify(loseRoster.id), 409, 'SYSBUILD_STATE');
    const untouched = await sqlGet('SELECT rev,disposition FROM sysbuild_tasks WHERE id=?', [loseRoster.id]);
    assert.deepStrictEqual([untouched.rev,untouched.disposition], [1,null]);
    assert.deepStrictEqual(await sqlAll('SELECT id FROM sysbuild_task_confirm_rounds WHERE task_id=?', [loseRoster.id]), []);

    const readonlyPid = await H.newProject();
    const readonlyDept = await H.seedParty(readonlyPid, '只读的现任负责人', U.own, U.ro);
    await H.produceEffectiveOverall(readonlyPid);
    await startDev(readonlyPid);
    const item = (await create(U.pm, readonlyPid)).body.task;
    const pendingReadonly = await classify(item.id);
    assert.strictEqual(pendingReadonly.status, 200, pendingReadonly.text);
    expectErr(await create(U.ro, readonlyPid), 403, 'SYSBUILD_FORBIDDEN');
    const signed = await decide(U.ro, pendingReadonly.body.task, readonlyDept.party);
    assert.strictEqual(signed.status, 200, signed.text);
    assert.strictEqual(signed.body.task.close_kind, 'scope_removed');
  });

  test(CLOSE, async () => {
    const pid = await H.newProject();
    await H.produceEffectiveOverall(pid);
    const bid = await H.defaultBatchId(pid);
    await H.acceptEffective(pid, bid);
    const live = await post(U.pm, '/batches/' + bid + '/golive');
    assert.strictEqual(live.status, 200, live.text);
    await sqlRun("UPDATE sysbuild_golive_events SET created_at=datetime('now','localtime','-1 hour') WHERE batch_id=?", [bid]);
    await H.prepareAdditionalClosingCards(pid);
    const plan = () => get(U.pm, '/projects/' + pid + '/plan').then((r) => r.body);
    const nodes = (await plan()).nodes;
    const phase = nodes.find((n) => n.template_key === 'p_closing').id;
    const ordinary = nodes.find((n) => n.template_key === 'b_dev').id;
    const start = (nid) => post(U.pm, '/nodes/' + nid + '/start');
    const close = (nid) => post(U.pm, '/nodes/' + nid + '/close');
    assert.strictEqual((await start(phase)).status, 200);
    assert.strictEqual((await start(ordinary)).status, 200);
    const task = (await post(U.pm, '/nodes/' + ordinary + '/tasks', { title: '阶段结束后仍要回复的任务', assignee_user_id: U.pm })).body.task;
    assert.strictEqual((await close(ordinary)).status, 200, '普通阶段允许 PM 手动收口，项目结项仍检查未结事项');
    const pv = await H.mkPreparedVersion(await H.mkPackage(pid, 'closing'));
    const versionPath = '/package-versions/' + pv;
    const submit = () => post(U.pm, versionPath + '/submit');
    const denied = await submit();
    expectErr(denied, 409, 'SYSBUILD_STATE');
    const items = [
      { kind: 'unclassified', id: task.id, title: task.title, node_id: ordinary },
    ];
    assert.deepStrictEqual(denied.body.pending_work, items);
    const read = await get(U.pm, versionPath);
    assert.deepStrictEqual(read.body.submit_block, denied.body);
    assert.strictEqual(read.body.actions.submit, false);
    const direct = await close(phase);
    expectErr(direct, 409, 'SYSBUILD_CLOSE_BLOCKED');
    assert.deepStrictEqual(direct.body.blockers.find((b) => b.code === 'PENDING_PROJECT_WORK').pending_work, items);
    const visible = (await plan()).nodes.find((n) => n.id === phase);
    assert.strictEqual(visible.actions.close, false);
    assert.deepStrictEqual(visible.close_blockers, direct.body.blockers);
    const classified = await post(U.pm, detailPath(task.id) + '/classify', { expected_rev: 1, disposition: 'now', kind: 'bug', scope_impact: 'in_scope' });
    assert.strictEqual(classified.status, 200, classified.text);
    assert.strictEqual((await post(U.pm, '/tasks/' + task.id + '/result', { status: 'done', expected_rev: 2 })).status, 200);
    const submitted = await submit();
    assert.strictEqual(submitted.status, 200, submitted.text);
    await H.confirmAll(pv);
    const late = (await create(U.pm, pid)).body.task;
    assert.strictEqual((await close(phase)).status, 409);
    assert.strictEqual((await post(U.pm, detailPath(late.id) + '/withdraw', { expected_rev: late.rev, reason: '重复登记' })).status, 200);
    const [closing, concurrent] = await Promise.all([close(phase), create(U.pm, pid)]);
    if (closing.status === 200) expectErr(concurrent, 409, 'SYSBUILD_PROJECT_READONLY');
    else {
      expectErr(closing, 409, 'SYSBUILD_CLOSE_BLOCKED');
      assert.strictEqual(concurrent.status, 201, concurrent.text);
      assert.strictEqual((await post(U.pm, detailPath(concurrent.body.task.id) + '/withdraw', { expected_rev: concurrent.body.task.rev, reason: '关闭前复核重复项' })).status, 200);
      assert.strictEqual((await close(phase)).status, 200);
    }
    assert.strictEqual((await plan()).project.status, 'closed');
    expectErr(await create(U.pm, pid), 409, 'SYSBUILD_PROJECT_READONLY');
    expectErr(await post(U.pm, '/nodes/' + ordinary + '/tasks', { title: '归档后试加任务', assignee_user_id: U.pm }), 409, 'SYSBUILD_PROJECT_READONLY');
    assert.deepStrictEqual(await sqlAll("SELECT id FROM sysbuild_tasks WHERE project_id=? AND handle_status NOT IN ('closed','done')", [pid]), []);
  });

  const intents = pid => sqlAll('SELECT id,purpose,ref_type,ref_id,recipient_user_id,status,attempts,last_error FROM sysbuild_send_intents WHERE project_id=? ORDER BY id',[pid]);
  async function todoContains(uid, kind, taskId) {
    const result = await get(uid, '/my/todo');
    assert.strictEqual(result.status, 200, result.text);
    return result.body.items[kind].some(item => item.work_task_id === taskId);
  }

  test(NOTICES, async () => {
    await seedDingIds();
    const pid = await H.newProject();
    await seedDev(pid);
    const demand = await H.seedParty(pid, '需求方', U.own, U.del);
    await addMember(pid, U.m1, { party: demand.party });
    await H.produceEffectiveOverall(pid);
    await startDev(pid);
    const before = await intents(pid);
    const opened = await create(U.m1, pid, { assignee_user_id: U.x2 });
    assert.strictEqual(opened.status, 201, opened.text);
    const task = opened.body.task;
    assert.ok(await todoContains(U.pm, 'task_classify', task.id));
    assert.ok(await todoContains(U.x2, 'work_task', task.id));
    assert.strictEqual(await todoContains(U.own, 'work_task', task.id), false);
    const classify = await post(U.pm, detailPath(task.id) + '/classify', { expected_rev: task.rev, kind: 'feature', scope_impact: 'decrease', disposition: 'now' });
    assert.strictEqual(classify.status, 200, classify.text);
    const cut = classify.body.task;
    const round = cut.confirm_rounds.find(r => r.status === 'pending');
    assert.ok(round);
    assert.strictEqual(await todoContains(U.x2, 'work_task', task.id), false);
    assert.ok(await todoContains(U.del, 'task_confirm', task.id));
    assert.strictEqual(await todoContains(U.own, 'task_confirm', task.id), false);
    assert.ok(await todoContains(U.pm, 'task_confirm_unnotified', task.id));
    assert.deepStrictEqual(await intents(pid), before, '建任务、定性与建立待确认轮次都不自动写发送意图');
    const notify = await post(U.pm, '/task-confirm-rounds/' + round.id + '/notify', { expected_rev: cut.rev });
    assert.strictEqual(notify.status, 200, notify.text);
    const newIntents = (await intents(pid)).slice(before.length);
    assert.deepStrictEqual(newIntents.map(r => [r.purpose,r.ref_type,r.ref_id,r.recipient_user_id]), [['task_confirm_request','task_confirm_round',round.id,U.del]]);
    const current = (await get(U.del, detailPath(task.id))).body.task;
    const object = await post(U.del, '/task-confirm-rounds/' + round.id + '/decide', { expected_rev: current.rev, party_id: demand.party, decision: 'object', text:'继续原范围' });
    assert.strictEqual(object.status, 200, object.text);
    assert.strictEqual(await todoContains(U.del, 'task_confirm', task.id), false);
    assert.ok(await todoContains(U.pm, 'task_classify', task.id));
    assert.deepStrictEqual((await intents(pid)).map(i => i.id), [...before,...newIntents].map(i => i.id), '确认表态不生成新的发送意图');
  });

  test(RETRY, async () => {
    const kit = getKit();
    if (!kit) return skip;
    kit.ding.reset();
    const pid = await H.newProject();
    await seedDev(pid);
    await startDev(pid);
    const task = (await create(U.pm, pid, { assignee_user_id: U.x2 })).body.task;
    const notice = async () => {
      const current = (await get(U.pm, detailPath(task.id))).body.task;
      return post(U.pm, detailPath(task.id) + '/notify', { expected_rev: current.rev, force_resend: true });
    };
    const failed = async () => {
      await sqlRun("UPDATE users SET status='disabled' WHERE id=?", [U.x2]);
      const response = await notice();
      assert.strictEqual(response.status, 200, response.text);
      const intent = (await intents(pid)).at(-1);
      assert.deepStrictEqual([intent.purpose,intent.status,intent.recipient_user_id], ['work_task_notify','failed',U.x2]);
      assert.match(intent.last_error,/停用/);
      await sqlRun("UPDATE users SET status='active' WHERE id=?", [U.x2]);
      return intent;
    };
    const resend = () => post(U.pm, '/projects/' + pid + '/send-intents/resend');
    try {
      const recover = await failed();
      assert.strictEqual(kit.ding.sends().length, 0);
      assert.strictEqual((await resend()).status, 200);
      assert.strictEqual((await intents(pid)).find(row => row.id === recover.id).status, 'sent');
      assert.strictEqual(kit.ding.sends().length, 1);
      const stale = await failed();
      const current = (await get(U.pm, detailPath(task.id))).body.task;
      const reassign = await post(U.pm, detailPath(task.id) + '/assign', { expected_rev: current.rev, assignee_user_id: U.x1 });
      assert.strictEqual(reassign.status, 200, reassign.text);
      assert.strictEqual((await resend()).status, 200);
      const skipped = (await intents(pid)).find(row => row.id === stale.id);
      assert.strictEqual(skipped.status, 'sent');
      assert.match(skipped.last_error, /无需发送/);
      assert.strictEqual(kit.ding.sends().length, 1, '换人后的旧手动意图不能补发给前任负责人');
    } finally {
      await sqlRun("UPDATE users SET status='active' WHERE id=?", [U.x2]);
      kit.ding.reset();
    }
  });

  test(MANUAL_NOTIFY, async () => {
    const kit = getKit();
    if (kit) kit.ding.reset();
    await seedDingIds();
    const pid = await H.newProject('outsource');
    await seedDev(pid);
    const demand = await H.seedParty(pid, '业务协作部', U.own, U.del);
    await addMember(pid, U.m1, { party: demand.party });
    const nodes = (await get(U.pm, '/projects/' + pid + '/plan')).body.nodes;
    const designNode = nodes.find((n) => n.template_key === 'b_design');
    const devNode = nodes.find((n) => n.template_key === 'b_dev');
    assert.ok(designNode && devNode, '外包项目具备设计阶段与开发阶段');

    assert.strictEqual((await post(U.pm, '/nodes/' + designNode.id + '/start')).status, 200);

    // ① 业务方成员可在设计阶段 / 开发阶段直接建任务；只读 403、项目外 404；建任务绝不自动发钉钉
    expectErr(await post(U.ro, '/nodes/' + designNode.id + '/tasks', { title: '只读试建任务', assignee_user_id: U.x2 }), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await post(U.out, '/nodes/' + designNode.id + '/tasks', { title: '外部试建任务', assignee_user_id: U.x2 }), 404, 'SYSBUILD_NOT_FOUND');
    const bizTaskRes = await post(U.m1, '/nodes/' + designNode.id + '/tasks', { title: '原型弹窗补充抄送人字段', assignee_user_id: U.x2, planned_on: '2026-12-10' });
    assert.strictEqual(bizTaskRes.status, 201, bizTaskRes.text);
    const bizTask = bizTaskRes.body.task;
    assert.strictEqual(bizTask.created_by, U.m1, '创建人为业务成员');
    assert.strictEqual(bizTask.creator_name, await personName(U.m1), '创建人姓名');
    assert.strictEqual(bizTask.actions.notify, true, '创建人具备手动发通知标志');
    assert.strictEqual(bizTask.notify_summary.status, 'none', '初始未通知');
    assert.strictEqual((await sqlAll("SELECT id FROM sysbuild_send_intents WHERE project_id=? AND purpose='work_task_notify'", [pid])).length, 0, '建任务不自动推送钉钉');

    // ② 权限边界：非创建人且非 PM 的成员不能发通知；创建人可手动发送
    expectErr(await itemAction(U.x1, bizTask.id, '/notify'), 403, 'SYSBUILD_FORBIDDEN');
    const firstSend = await itemAction(U.m1, bizTask.id, '/notify');
    assert.strictEqual(firstSend.status, 200, firstSend.text);
    assert.strictEqual(firstSend.body.ok, true, '首次任务手动发送结果：' + JSON.stringify(firstSend.body));
    assert.strictEqual(firstSend.body.delivery.outcome, 'sent');
    assert.strictEqual(firstSend.body.task.notify_summary.status, 'sent');
    assert.strictEqual(firstSend.body.task.notify_summary.sent_count, 1);
    if (kit) {
      const msg = kit.ding.sends().find((r) => r.title === '【系统建设记录】阶段任务通知' && r.markdown.includes('work_task=' + bizTask.id));
      assert.ok(msg, '阶段任务钉钉卡片已发送');
      assert.ok(msg.markdown.includes('设计阶段'), '卡片包含阶段名');
      assert.ok(msg.markdown.includes('原型弹窗补充抄送人字段'), '卡片包含任务标题');
      assert.ok(msg.markdown.includes('[查看任务]('), '卡片含直达任务按钮');
      assert.ok(msg.markdown.includes('/Sys_Build.html?project=' + pid + '&tab=plan&node=' + designNode.id + '&work_task=' + bizTask.id));
      assert.deepStrictEqual(msg.userIds, ['ding-u' + U.x2]);
    }

    // ③ 防手抖重复发送：默认 409 SYSBUILD_ALREADY_NOTIFIED；确认重发 force_resend:true 可再次提醒（PM 也可提醒）
    expectErr(await itemAction(U.m1, bizTask.id, '/notify'), 409, 'SYSBUILD_ALREADY_NOTIFIED');
    const secondSend = await itemAction(U.pm, bizTask.id, '/notify', { force_resend: true });
    assert.strictEqual(secondSend.status, 200, secondSend.text);
    assert.strictEqual(secondSend.body.ok, true, '二次任务提醒结果：' + JSON.stringify(secondSend.body));
    assert.strictEqual(secondSend.body.task.notify_summary.sent_count, 2);

    // ④ 开发阶段建任务：停用收件人导致失败，恢复后无需 force_resend 直接重试成功，且 send-intents 带 ref_node_id
    const devTask = (await post(U.m1, '/nodes/' + devNode.id + '/tasks', { title: '补充联调样例数据', assignee_user_id: U.x2 })).body.task;
    try {
      await sqlRun("UPDATE users SET status='disabled' WHERE id=?", [U.x2]);
      const failSend = await itemAction(U.m1, devTask.id, '/notify');
      assert.strictEqual(failSend.status, 200, failSend.text);
      assert.strictEqual(failSend.body.ok, false, '停用收件人应失败');
      assert.strictEqual(failSend.body.delivery.outcome, 'failed');
      assert.strictEqual(failSend.body.task.notify_summary.status, 'failed');
      assert.match(failSend.body.intent.last_error, /停用/);
      await sqlRun("UPDATE users SET status='active' WHERE id=?", [U.x2]);
      const retrySend = await itemAction(U.m1, devTask.id, '/notify');
      assert.strictEqual(retrySend.status, 200, retrySend.text);
      assert.strictEqual(retrySend.body.ok, true, '恢复后重试结果：' + JSON.stringify(retrySend.body));
      assert.strictEqual(retrySend.body.task.notify_summary.status, 'sent');
      assert.strictEqual(retrySend.body.task.notify_summary.sent_count, 1);
      assert.strictEqual(retrySend.body.intent.id, failSend.body.intent.id, '失败重试沿用同一条 N2 意图');
      assert.strictEqual(retrySend.body.intent.attempts, 2, '先失败后成功都计入尝试次数');
      const retriedEvents = await sqlAll("SELECT payload_json FROM sysbuild_events WHERE project_id=? AND object_type='send_intent' AND object_id=? AND event_type='send_intent_attempted' ORDER BY id", [pid,retrySend.body.intent.id]);
      assert.deepStrictEqual(retriedEvents.map(e=>JSON.parse(e.payload_json).outcome), ['failed','sent']);
    } finally {
      await sqlRun("UPDATE users SET status='active' WHERE id=?", [U.x2]);
    }
    const intentList = (await get(U.pm, '/projects/' + pid + '/send-intents')).body.items;
    const taskIntentItem = intentList.find((row) => row.purpose === 'work_task_notify' && row.ref_id === devTask.id);
    assert.ok(taskIntentItem && taskIntentItem.ref_node_id === devNode.id, '通知处理列表带任务所属阶段 ref_node_id');

    // ⑤ 任务完成后禁止再发送，只读保留历史通知次数
    assert.strictEqual((await itemAction(U.pm, bizTask.id, '/result', { status: 'done', text: '原型已调整完成' })).status, 200);
    expectErr(await itemAction(U.m1, bizTask.id, '/notify', { force_resend: true }), 409, 'SYSBUILD_STATE');
    const doneTask = (await get(U.m1, '/tasks/' + bizTask.id)).body.task;
    assert.strictEqual(doneTask.actions.notify, false);
    assert.strictEqual(doneTask.notify_summary.sent_count, 2);

    const before = (await intents(pid)).length;
    const newItem = (await create(U.m1, pid, { title: '批量导出列配置' })).body.task;
    assert.strictEqual((await intents(pid)).length, before);
    expectErr(await itemAction(U.x1, newItem.id, '/notify-pm', { kind:'triage' }), 403, 'SYSBUILD_FORBIDDEN');
    const sent = await itemAction(U.m1, newItem.id, '/notify-pm', { kind:'triage' });
    assert.strictEqual(sent.status, 200, sent.text);
    const last = (await intents(pid)).at(-1);
    assert.deepStrictEqual([last.purpose,last.ref_type,last.ref_id,last.recipient_user_id,last.status], ['task_triage_notice','work_task',newItem.id,U.pm,'sent']);
    expectErr(await itemAction(U.m1, newItem.id, '/notify-pm', { kind:'triage' }), 409, 'SYSBUILD_ALREADY_NOTIFIED');
    assert.strictEqual((await itemAction(U.m1, newItem.id, '/notify-pm', { kind:'triage',force_resend:true })).status, 200);
    const pmTask = (await create(U.pm, pid)).body.task;
    expectErr(await itemAction(U.pm, pmTask.id, '/notify-pm', { kind:'triage' }), 409, 'SYSBUILD_STATE');
    const classified = await itemAction(U.pm, newItem.id, '/classify', { disposition:'no',kind:'feature',scope_impact:'increase',disposition_text:'已有导出列配置入口' });
    assert.strictEqual(classified.status, 200, classified.text);
    expectErr(await itemAction(U.m1, newItem.id, '/notify-pm', { kind:'triage',force_resend:true }), 409, 'SYSBUILD_STATE');
  });

  test(COLLAB_AND_ARCHIVE, async () => {
    const kit = getKit();
    if (kit) kit.ding.reset();
    await seedDingIds();
    const pid = await H.newProject('outsource');
    await seedDev(pid);
    const demand = await H.seedParty(pid, '业务协作部', U.own, U.del);
    await addMember(pid, U.m1, { party: demand.party });
    const nodes = (await get(U.pm, '/projects/' + pid + '/plan')).body.nodes;
    const devNode = nodes.find((n) => n.template_key === 'b_dev');
    assert.ok(devNode, '外包项目具备开发阶段');

    // ① 固定测试环境地址：初始为空；需求方与只读无权维护（403）；非法 URL 400；开发方/PM/管理员可维护并留痕历史
    const env0 = await get(U.m1, '/projects/' + pid + '/test-env');
    assert.strictEqual(env0.status, 200, env0.text);
    assert.strictEqual(env0.body.test_env, null);
    assert.strictEqual(env0.body.actions.update, false, '需求方不可维护测试地址');
    expectErr(await api(U.m1, 'PUT', '/sysbuild/projects/' + pid + '/test-env', { url: 'http://192.168.1.192:48081/crmtest' }), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await api(U.ro, 'PUT', '/sysbuild/projects/' + pid + '/test-env', { url: 'http://192.168.1.192:48081/crmtest' }), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await api(U.x2, 'PUT', '/sysbuild/projects/' + pid + '/test-env', { url: 'javascript:alert(1)' }), 400, 'SYSBUILD_INVALID_INPUT');
    const env1 = await api(U.x2, 'PUT', '/sysbuild/projects/' + pid + '/test-env', {
      url: 'http://192.168.1.192:48081/crmtest',
      data_status: 'pending_desensitize',
      account_guide: '联系开发方负责人私发账号，严禁公开密码',
      note: '首版部署人员与工资查询',
    });
    assert.strictEqual(env1.status, 200, env1.text);
    assert.strictEqual(env1.body.test_env.url, 'http://192.168.1.192:48081/crmtest');
    assert.strictEqual(env1.body.test_env.data_status, 'pending_desensitize');
    assert.strictEqual(env1.body.history.length, 1);
    const env2 = await api(U.pm, 'PUT', '/sysbuild/projects/' + pid + '/test-env', {
      url: 'http://192.168.1.192:48081/crmtest',
      data_status: 'desensitized',
      account_guide: '联系开发方负责人私发测试账号',
      note: '已完成测试数据脱敏并更新导出表头',
    });
    assert.strictEqual(env2.status, 200, env2.text);
    assert.strictEqual(env2.body.test_env.data_status, 'desensitized');
    assert.strictEqual(env2.body.history.length, 2, '两次更新均留痕');

    assert.strictEqual((await post(U.pm, '/nodes/' + devNode.id + '/start')).status, 200);

    // ② 任务提交复核 → 待复核 → 不可自批 → 手动提醒复核 → 退回重改 → 二轮提交 → 确认到位关闭
    const task = (await post(U.m1, '/nodes/' + devNode.id + '/tasks', { title: '修正工资导出表头为中文名称', assignee_user_id: U.x2 })).body.task;
    assert.strictEqual(task.review.status, 'none');
    assert.strictEqual(task.actions.submit_review, false, '发起人非办理人/PM，不能代提交完成');
    const devView0 = (await get(U.x2, '/tasks/' + task.id)).body.task;
    assert.strictEqual(devView0.actions.submit_review, true);
    assert.strictEqual(devView0.actions.review, false);
    assert.strictEqual(devView0.actions.notify_review, false, '未提交前不能发复核提醒');
    expectErr(await post(U.x2, '/tasks/' + task.id + '/submit-review', { text: '太短' }), 400, 'SYSBUILD_INVALID_INPUT');

    const img1 = await (async () => {
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP0sAAAAASUVORK5CYII=', 'base64');
      const form = new FormData();
      form.append('file', new Blob([png], { type: 'image/png' }), '微调截图1.png');
      const r = await upload(U.x2, '/sysbuild/projects/' + pid + '/attachments/stage', form);
      assert.strictEqual(r.status, 200, r.text);
      return r.body.attachment.id;
    })();
    const sub1 = await post(U.x2, '/tasks/' + task.id + '/submit-review', {
      expected_rev: task.rev,
      text: '已修正工资查询页面导出表头并部署至固定测试环境，请核对截图。',
      attachment_ids: [img1],
    });
    assert.strictEqual(sub1.status, 200, sub1.text);
    assert.strictEqual(sub1.body.task.handle_status, 'in_review', '提交复核后进入待复核');
    assert.strictEqual(sub1.body.task.review.status, 'submitted');
    assert.strictEqual(sub1.body.task.review.rounds, 1);
    assert.strictEqual(sub1.body.task.actions.notify_review, true);
    assert.strictEqual(sub1.body.task.actions.review, false, '办理人本人不能复核自己提交的结果');
    const sid1 = sub1.body.task.review.latest_submission.event_id;
    const review = (user, taskId, body, sid) => itemAction(user, taskId, '/review', { expected_submission_event_id: sid, ...body });
    expectErr(await review(U.x2, task.id, { decision: 'approve' }, sid1), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await review(U.x1, task.id, { decision: 'approve' }, sid1), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await review(U.ro, task.id, { decision: 'approve' }, sid1), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await review(U.del, task.id, { decision: 'approve' }, sid1), 403, 'SYSBUILD_FORBIDDEN'); // F12：需求方其他成员不能代提出人验收
    expectErr(await review(U.pm, task.id, { decision: 'approve' }, sid1), 403, 'SYSBUILD_FORBIDDEN'); // F12：PM 也不能代验收（可直接标完成）

    const revNotify = await itemAction(U.x2, task.id, '/notify-review');
    assert.strictEqual(revNotify.status, 200, revNotify.text);
    assert.strictEqual(revNotify.body.ok, true, '复核提醒发送成功：' + JSON.stringify(revNotify.body));
    assert.strictEqual(revNotify.body.task.review.notify_summary.status, 'sent');
    if (kit) {
      const msg = kit.ding.sends().find((r) => r.title === '【系统建设记录】任务自测完成待验收' && r.markdown.includes('work_task=' + task.id));
      assert.ok(msg, '复核提醒钉钉卡片已发送');
    }
    const repeatReview = await itemAction(U.x2, task.id, '/notify-review');
    expectErr(repeatReview, 409, 'SYSBUILD_ALREADY_NOTIFIED');
    assert.strictEqual(repeatReview.body.block_code, 'CONFIRM_RESEND', 'FB-1c M2：被挡住的写端点回包带稳定原因码');
    assert.deepStrictEqual([(await get(U.x2, '/tasks/' + task.id)).body.task.actions.notify_review, (await get(U.x2, '/tasks/' + task.id)).body.task.actions.notify_review_block], [false, 'CONFIRM_RESEND'], '读标志同源：已送达本轮后标志为假且给同一个代码');

    // 需求方退回重改（必填退回说明）
    expectErr(await review(U.m1, task.id, { decision: 'reject' }, sid1), 400, 'SYSBUILD_INVALID_INPUT');
    const rej1 = await review(U.m1, task.id, { decision: 'reject', text: '测试环境导出 Excel 仍缺少部门名称列，请补齐后再提交' }, sid1);
    assert.strictEqual(rej1.status, 200, rej1.text);
    assert.strictEqual(rej1.body.task.handle_status, 'rework');
    assert.strictEqual(rej1.body.task.review.status, 'rejected');
    assert.strictEqual(rej1.body.task.review.history.length, 2);
    expectErr(await review(U.m1, task.id, { decision: 'approve' }, sid1), 409, 'SYSBUILD_STATE');

    // 开发二轮提交 + 需求方确认到位关闭任务（二轮提交带最新复核状态事件编号——退回事件，H2；复核决定仍带具体的提交事件编号 B2）
    const sub2 = await post(U.x2, '/tasks/' + task.id + '/submit-review', { expected_rev: rej1.body.task.rev, text: '已补齐部门名称列并重新部署至测试环境，请再次核对。', expected_review_event_id: rej1.body.task.review.latest_review_event_id });
    assert.strictEqual(sub2.status, 200, sub2.text);
    assert.strictEqual(sub2.body.task.review.rounds, 2);
    assert.strictEqual(sub2.body.task.review.status, 'submitted');
    const sid2 = sub2.body.task.review.latest_submission.event_id;
    const app2 = await review(U.m1, task.id, { decision: 'approve', text: '已在测试环境核对导出表头与部门列，确认到位' }, sid2);
    assert.strictEqual(app2.status, 200, app2.text);
    assert.strictEqual(app2.body.task.handle_status, 'done');
    assert.strictEqual(app2.body.task.review.status, 'approved');
    assert.strictEqual(app2.body.task.review.history.length, 4);
    assert.match(app2.body.task.result_text, /验收意见：.*确认到位/);

    // ③ 历史归档留痕记录：仅平台管理员可修改/作废/删遮蔽附件，PM 与登记人本人只读；且不破坏 GET /entries/:eid 的 27 键契约
    const histAtt = await stageImage(pid);
    const createdHist = await post(U.pm, '/projects/' + pid + '/entries', {
      type: 'material',
      purpose: 'general',
      title: '【历史归档】前期群沟通记录归档',
      body: '中途纳管前的历史群聊与文档归档，仅作留痕。',
      attachment_ids: [histAtt],
      historical_archive: true,
    });
    assert.strictEqual(createdHist.status, 201, createdHist.text);
    const histId = createdHist.body.entry.id;

    // 校验普通登记也可后续调用 archive-lock 转为历史留痕
    const normalEntry = await post(U.m1, '/projects/' + pid + '/entries', {
      type: 'note',
      purpose: 'general',
      title: '后续再锁定的历史纪要',
      body: '记录历史会议要点，待锁定留痕。',
      no_written_evidence: true,
      no_evidence_reason: '口头历史纪要确无额外书面附件需要补充说明',
    });
    assert.strictEqual(normalEntry.status, 201, normalEntry.text);
    const lockId = normalEntry.body.entry.id;
    const lockEvent = (await get(U.pm, '/entries/' + lockId)).body.latest_event_id; // B33：上锁带该登记最新事件编号
    assert.ok(Number.isInteger(lockEvent) && lockEvent > 0, '详情给出最新事件编号');
    expectErr(await post(U.m1, '/entries/' + lockId + '/archive-lock', { expected_event_id: lockEvent }), 403, 'SYSBUILD_FORBIDDEN');
    const lockedRes = await post(U.pm, '/entries/' + lockId + '/archive-lock', { expected_event_id: lockEvent });
    assert.strictEqual(lockedRes.status, 200, lockedRes.text);
    assert.strictEqual(lockedRes.body.historical_archive, true);

    // 验证历史归档对非管理员（含 PM 与原登记人）严格只读，对管理员可调整
    const pmHistView = await get(U.pm, '/entries/' + histId);
    assert.strictEqual(pmHistView.status, 200, pmHistView.text);
    assert.strictEqual(pmHistView.body.historical_archive, true);
    assert.strictEqual(pmHistView.body.can_archive_lock, false);
    assert.strictEqual(pmHistView.body.entry.actions.correct, false, 'PM 对历史留痕归档不可更正');
    assert.strictEqual(pmHistView.body.entry.actions.void, false, 'PM 对历史留痕归档不可作废');
    assert.strictEqual(Object.keys(pmHistView.body.entry).length, 27, 'entry 严格保持 27 键契约');
    expectErr(await post(U.pm, '/entries/' + histId + '/actions', { action: 'correct', text: 'PM 尝试修改历史留痕' }), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await post(U.pm, '/entries/' + histId + '/actions', { action: 'void', reason: 'PM 尝试作废历史留痕' }), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await post(U.m1, '/entries/' + lockId + '/actions', { action: 'correct', text: '登记人本人尝试修改历史留痕' }), 403, 'SYSBUILD_FORBIDDEN');
    // 附件同样受历史归档只读保护：PM 不可删除/遮蔽，GET /attachments/:aid 的 mask/delete 也为 false
    const pmAttView = await get(U.pm, '/attachments/' + histAtt);
    assert.strictEqual(pmAttView.body.attachment.actions.delete, false, 'PM 不可软删除历史归档附件');
    assert.strictEqual(pmAttView.body.attachment.actions.mask, false, 'PM 不可遮蔽历史归档附件');
    expectErr(await post(U.pm, '/attachments/' + histAtt + '/delete', {}), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await post(U.pm, '/attachments/' + histAtt + '/mask', { reason: 'PM 尝试遮蔽' }), 403, 'SYSBUILD_FORBIDDEN');

    // 列表返回 historical_archive_ids
    const listRes = await get(U.m1, '/projects/' + pid + '/entries');
    assert.ok(listRes.body.historical_archive_ids.includes(histId) && listRes.body.historical_archive_ids.includes(lockId));

    // Q1：「管理员」只指平台管理员。普通 admin 角色账号（非成员）对归档登记不可更正 / 作废，对归档附件不可遮蔽 / 删除，读接口标志同源为假。
    const plainAdminView = await get(U.admin, '/entries/' + histId);
    assert.strictEqual(plainAdminView.status, 200, plainAdminView.text);
    assert.strictEqual(plainAdminView.body.entry.actions.correct, false, '普通 admin 不可更正历史留痕');
    assert.strictEqual(plainAdminView.body.entry.actions.void, false, '普通 admin 不可作废历史留痕');
    expectErr(await post(U.admin, '/entries/' + histId + '/actions', { action: 'correct', text: '普通 admin 尝试修改历史留痕' }), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await post(U.admin, '/entries/' + histId + '/actions', { action: 'void', reason: '普通 admin 尝试作废历史留痕' }), 403, 'SYSBUILD_FORBIDDEN');
    const plainAdminAtt = await get(U.admin, '/attachments/' + histAtt);
    assert.strictEqual(plainAdminAtt.body.attachment.actions.mask, false, '普通 admin 不可遮蔽历史归档附件');
    assert.strictEqual(plainAdminAtt.body.attachment.actions.delete, false, '普通 admin 不可删除历史归档附件');
    expectErr(await post(U.admin, '/attachments/' + histAtt + '/mask', { reason: '普通 admin 尝试遮蔽' }), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await post(U.admin, '/attachments/' + histAtt + '/delete', {}), 403, 'SYSBUILD_FORBIDDEN');
    // 平台管理员可正常查看并调整历史留痕
    const adminHistView = await get(U.superAdmin, '/entries/' + histId);
    assert.strictEqual(adminHistView.body.entry.actions.correct, true, '平台管理员可更正历史留痕');
    assert.strictEqual(adminHistView.body.entry.actions.void, true, '平台管理员可作废历史留痕');
    const superAtt = await get(U.superAdmin, '/attachments/' + histAtt);
    assert.strictEqual(superAtt.body.attachment.actions.mask, true, '平台管理员可遮蔽历史归档附件');
    const adminCorrect = await post(U.superAdmin, '/entries/' + histId + '/actions', { action: 'correct', text: '管理员勘误：补充原始沟通时间节点说明' });
    assert.strictEqual(adminCorrect.status, 201, adminCorrect.text);
    assert.strictEqual(adminCorrect.body.entry.has_correction, true);
  });
}

const workMutations = [
  { id: 'U2 事项误挂最先开始的阶段', expect: [PROPOSE], edits: [
    { file: 'work-core.js', from: 'ORDER BY (n.batch_id IS NOT NULL) DESC', to: 'ORDER BY (n.batch_id IS NOT NULL) ASC' },
  ] },
  { id: 'U2 把开发领导误认作事项影响填报人', expect: [PROXY], edits: [
    { file: 'work-core.js', from: 'await confirmations.currentDelegate(q, partyId, options)', to: 'await confirmations.currentOwner(q, partyId, options)' },
  ] },
  { id: 'U2 代填影响未校验真实截图', expect: [PROXY], edits: [
    { file: 'work.js', from: 'await verifyScreenshot(q,ids);', to: '' },
  ] },
  { id: 'U3 任何一份同意即结束轮次', expect: [CUT], edits: [
    { file: 'task-confirm-api.js', from: `else if (!await q.get("SELECT id FROM sysbuild_task_confirm_votes WHERE round_id=? AND status<>'agree' LIMIT 1",[id])) status = 'agreed';`, to: "else status = 'agreed';" },
  ] },
  { id: 'U3 PM 可以代替本部门负责人表态', expect: [CUT], edits: [
    { file: 'rules.js', from: 'can: (identity, project, t) => t.ownVote === true || canProxyAsSuperAdmin(identity),', to: 'can: (identity, project, t) => identity.isPm || t.ownVote === true || canProxyAsSuperAdmin(identity),' },
  ] },
  { id: 'B5.2 结项提交绕过待办', expect: [CLOSE], edits: [
    { file: 'rules.js', from: "if (t.packageType === 'closing' && t.pendingWork) return b('CLOSING_PENDING_WORK', t.pendingWork);", to: '' },
  ] },
  { id: 'B5.2 结项收口绕过待办', expect: [CLOSE], edits: [
    { file: 'plan.js', from: 'if (f.pendingWork?.length) {', to: 'if (false) {' },
  ] },
];

module.exports = { defineWorkCases, workMutations };

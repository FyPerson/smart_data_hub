'use strict';
// 平台管理员（routes/sysbuild/rules.js「平台管理员」段，2026-11-27 用户定：便于补录）：
//   名单内、平台角色为 admin 的账号（U.superAdmin，编号 1）不接管即可做 PM 的全部动作，并可代办须由对方本人做的确认与表态；
//   其余 admin 角色账号（U.admin）的权限不变。期望值一律手写，不取自被测代码。
const assert = require('node:assert/strict');
const path = require('node:path');

const T_PM = '平台管理员：不接管即可做 PM 的动作，普通管理员仍被拒';
const T_INIT = '平台管理员：本人发起立项——暂存附件、建依据版本、发送立项通知，自动建出待确认的立项版本（普通管理员仍被拒）';
const T_GATE = '平台管理员：标记不可冒用，只读否决与项目状态限制照旧';
const T_CONFIRM = '平台管理员：代办确认如实留痕';
const T_WORK = 'U2 平台管理员代填事项影响与定性，代办资格不计入个人待办';
const T_CUT = 'U3 平台管理员按部门现任授权代办表态，保留历史身份与说明';
const T_SELF = 'U3 平台管理员本人是办理或确认负责人时按本人记';
const T_RO = '平台管理员：只读账号不能代办，现任负责人仍可亲自表态';
const T_DIRECT = '平台管理员：直接完成任意阶段，跳过完成条件并如实留痕（里程碑记上线、结项关项目）';
const T_RECORD = 'U2 平台管理员移除登记和任务，保留一条审计记录并停止相关通知';
const T_EDIT = 'U2 平台管理员按所见字段和版本编辑任务，记录修改前后';

function defineSuperAdminCases(T) {
  const { test, U, api, upload, sqlGet, sqlAll, sqlRun, expectErr, addParty, addMember, addAppointment, addDelegation, confirm: H } = T;
  const get = (uid, url) => api(uid, 'GET', '/sysbuild' + url);
  const post = (uid, url, body = {}) => api(uid, 'POST', '/sysbuild' + url, body);
  const nodesOf = async (pid) => Object.fromEntries((await get(U.pm, `/projects/${pid}/plan`)).body.nodes.map((n) => [n.template_key, n]));
  const eventsOf = (pid, type) => sqlAll('SELECT operator_id, payload_json FROM sysbuild_events WHERE project_id = ? AND event_type = ? ORDER BY id', [pid, type]);
  const payloadOf = (event) => JSON.parse(event.payload_json);
  const denied = (r, label) => expectErr(r, 403, 'SYSBUILD_FORBIDDEN', label);
  const nameOf = async (uid) => (await sqlGet('SELECT COALESCE(display_name, username) AS name FROM users WHERE id = ?', [uid])).name;
  // 造一个待确认的立项包：一个需求部门（领导 leader、负责人 U.del），立项由领导确认。
  const submitInitiation = async (leader = U.own) => {
    const pid = await H.newProject();
    const party = await H.seedParty(pid, '补录需求部门', leader, U.del);
    const pk = await H.mkPackage(pid, 'initiation');
    const pv = await H.mkVersion(pk);
    await H.declareInitiationBasis(pv);
    const sent = await post(U.pm, `/package-versions/${pv}/submit`);
    assert.strictEqual(sent.status, 200, sent.text);
    const tasks = await H.tasksOf(pv);
    assert.deepStrictEqual(tasks.map((task) => task.user_id), [leader], '立项由需求部门领导确认');
    return { pid, pv, party, task: tasks[0] };
  };
  const viewersOf = async (pv) => (await sqlAll("SELECT user_id FROM sysbuild_views WHERE object_type = 'package_version' AND object_version_id = ? ORDER BY id", [pv])).map((row) => row.user_id);
  const confirmationsOf = (pv) => sqlAll('SELECT actor_user_id, decision FROM sysbuild_confirmations WHERE object_version_id = ? ORDER BY id', [pv]);
  // 开发方：领导 U.x1，负责人 responsible（缺省 U.x2）。返回负责人的授权编号。
  const seedDev = async (pid, responsible = U.x2) => {
    const party = await addParty(pid, '补录开发组', 'dev');
    const lead = await addMember(pid, U.x1, { party });
    return addDelegation(party, await addMember(pid, responsible, { party }), await addAppointment(party, lead, 'active'), 'active');
  };
  async function startDev(pid) {
    const node = (await nodesOf(pid)).b_dev;
    assert.ok(node);
    if (node.status !== 'in_progress') {
      const reopened = node.status === 'closed';
      const r = await post(U.pm, '/nodes/' + node.id + (reopened ? '/reopen' : '/start'), reopened ? {reason:'继续办理测试事项'} : {});
      assert.strictEqual(r.status, 200, r.text);
    }
  }
  async function newTask(pid, uid = U.pm, extra = {}) {
    const r = await post(uid,'/projects/' + pid + '/tasks',{title:'补录事项',body:'补录线下议定的说明',...extra});
    assert.strictEqual(r.status,201,r.text);
    return r.body.task;
  }
  const taskOf = async (uid,id) => (await get(uid,'/tasks/' + id)).body.task;
  const latestRound = task => task.confirm_rounds.reduce((a,b)=>a.round_no > b.round_no ? a : b);
  const openCutIn = async (pid, parties) => {
    await startDev(pid);
    const task = await newTask(pid);
    const r = await post(U.pm,'/tasks/' + task.id + '/classify',{expected_rev:task.rev,disposition:'now',kind:'improvement',scope_impact:'decrease'});
    assert.strictEqual(r.status,200,r.text);
    const round = latestRound(r.body.task);
    assert.strictEqual(round.status,'pending');
    assert.deepStrictEqual(round.votes.map(v=>v.party_id),parties.map(p=>p.party));
    return r.body.task;
  };
  const vote = (uid, task, party, decision = 'agree', extra = {}) => post(uid,'/task-confirm-rounds/' + latestRound(task).id + '/decide',{
    expected_rev:task.rev, party_id:party.party, decision, ...extra,
  });
  const proxy = (task, party, decision = 'agree', extra = {}) => vote(U.superAdmin,task,party,decision,{expected_delegation_id:party.dlg,...extra});
  async function screenshot(pid,uid) {
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP0sAAAAASUVORK5CYII=','base64');
    const form=new FormData();
    form.append('file',new Blob([png],{type:'image/png'}),'开发评估截图.png');
    const r=await upload(uid,'/sysbuild/projects/'+pid+'/attachments/stage',form);
    assert.strictEqual(r.status,200,r.text);
    return r.body.attachment.id;
  }

  test(T_PM, async () => {
    const pid = await H.newProject();
    const nodes = await nodesOf(pid);
    // 身份卡与项目级 actions：平台管理员不是 PM、不是成员，但维护类标志都为真；普通管理员不变。
    const mine = (await get(U.superAdmin, `/projects/${pid}`)).body;
    assert.deepStrictEqual([mine.me.is_admin, mine.me.is_super_admin, mine.me.is_pm, mine.me.is_member], [true, true, false, false]);
    assert.deepStrictEqual(
      [mine.actions.edit_basics, mine.actions.add_member, mine.actions.add_party, mine.actions.view_send_intents, mine.actions.takeover],
      [true, true, true, true, true]
    );
    assert.deepStrictEqual(mine.notify, { send_failed: 0 }, '能补发的人带发送失败条数');
    const plain = (await get(U.admin, `/projects/${pid}`)).body;
    assert.deepStrictEqual(
      [plain.me.is_admin, plain.me.is_super_admin, plain.actions.edit_basics, plain.actions.add_member, plain.actions.add_party, plain.actions.view_send_intents, plain.actions.takeover],
      [true, false, false, false, false, false, true]
    );
    assert.strictEqual(Object.hasOwn(plain, 'notify'), false);
    assert.strictEqual((await get(U.pm, `/projects/${pid}`)).body.me.is_super_admin, false);

    // 改基本信息
    const edit = { goal: '补录：按线下立项资料登记的项目目标' };
    denied(await api(U.admin, 'PATCH', `/sysbuild/projects/${pid}`, edit), '普通管理员改基本信息');
    const edited = await api(U.superAdmin, 'PATCH', `/sysbuild/projects/${pid}`, edit);
    assert.strictEqual(edited.status, 200, edited.text);
    assert.strictEqual(edited.body.project.goal, edit.goal);

    // 材料：卡片标志与上传执行同源；留痕如实记平台管理员本人
    const basis = `/nodes/${nodes.p_initiation.id}/materials/initiation-basis/versions`;
    const cardOf = async (uid) => (await get(uid, `/projects/${pid}/materials`)).body.cards.find((card) => card.key === 'initiation-basis');
    assert.deepStrictEqual((await cardOf(U.admin)).actions, { upload: false, mark_not_applicable: false });
    assert.deepStrictEqual((await cardOf(U.superAdmin)).actions, { upload: true, mark_not_applicable: false });
    denied(await post(U.admin, basis, { body: '线下立项纪要' }), '普通管理员上传材料');
    const att = await H.stageAtt(pid, U.superAdmin);
    const uploaded = await post(U.superAdmin, basis, { body: '线下立项纪要', attachment_ids: [att] });
    assert.strictEqual(uploaded.status, 201, uploaded.text);
    assert.deepStrictEqual((await eventsOf(pid, 'material_version_created')).map((event) => event.operator_id), [U.superAdmin]);

    // 排期、阶段开始、自建卡片、遮蔽附件
    const plan = { kind: 'plan', planned_start: H.PLAN_START, planned_end: H.PLAN_END };
    denied(await post(U.admin, `/nodes/${nodes.p_initiation.id}/schedule`, plan), '普通管理员排期');
    assert.strictEqual((await post(U.superAdmin, `/nodes/${nodes.p_initiation.id}/schedule`, plan)).status, 201);
    denied(await post(U.admin, `/nodes/${nodes.p_initiation.id}/start`), '普通管理员开始阶段');
    assert.strictEqual((await post(U.superAdmin, `/nodes/${nodes.p_initiation.id}/start`)).status, 200);
    denied(await post(U.admin, `/nodes/${nodes.b_dev.id}/material-cards`, { name: '补录资料' }), '普通管理员自建卡片');
    assert.strictEqual((await post(U.superAdmin, `/nodes/${nodes.b_dev.id}/material-cards`, { name: '补录资料' })).status, 201);
    denied(await post(U.admin, `/attachments/${att}/mask`, { reason: '该材料包含受控信息' }), '普通管理员遮蔽附件');
    assert.strictEqual((await post(U.superAdmin, `/attachments/${att}/mask`, { reason: '该材料包含受控信息' })).status, 200);

    // 另两个有独立权限入口的 PM 动作：加成员（membership.js）、看发送意图（notify.js）
    denied(await post(U.admin, `/projects/${pid}/members`, { user_id: U.m1, party_id: null }), '普通管理员加成员');
    const joined = await post(U.superAdmin, `/projects/${pid}/members`, { user_id: U.m1, party_id: null });
    assert.strictEqual(joined.status, 201, joined.text);
    assert.deepStrictEqual(await sqlAll('SELECT user_id, added_by FROM sysbuild_members WHERE project_id = ? AND user_id = ?', [pid, U.m1]), [{ user_id: U.m1, added_by: U.superAdmin }]);
    denied(await get(U.admin, `/projects/${pid}/send-intents`), '普通管理员看发送意图');
    assert.strictEqual((await get(U.superAdmin, `/projects/${pid}/send-intents`)).status, 200);

    // 补发通知（写入口，与看发送意图同一道权限）与软删附件（附件端点自己的判定）
    denied(await post(U.admin, `/projects/${pid}/send-intents/resend`), '普通管理员补发通知');
    assert.strictEqual((await post(U.superAdmin, `/projects/${pid}/send-intents/resend`)).status, 200);
    const spare = await H.stageAtt(pid, U.pm, 'c');
    denied(await post(U.admin, `/attachments/${spare}/delete`), '普通管理员软删附件');
    assert.strictEqual((await post(U.superAdmin, `/attachments/${spare}/delete`)).status, 200);
    assert.strictEqual((await sqlGet('SELECT deleted_at FROM sysbuild_attachments WHERE id = ?', [spare])).deleted_at !== null, true);

    // 登记来源方：能代登的人才有来源选项；第一项按本人身份写，后面是本项目的参与方
    const source = await addParty(pid, '补录来源部门', 'demand');
    const registration = async (uid) => (await get(uid, `/projects/${pid}/entries`)).body.registration;
    const sources = async (uid) => (await registration(uid)).source_choices;
    assert.strictEqual(await sources(U.admin), null);
    assert.deepStrictEqual(await sources(U.superAdmin), [{ id: null, label: '管理员本人登记' }, { id: source, label: '代登：补录来源部门' }]);
    assert.deepStrictEqual(await sources(U.pm), [{ id: null, label: 'PM 本人登记' }, { id: source, label: '代登：补录来源部门' }]);
    // 三张登记表单的可用标志：进度汇报、汇报节奏、临时汇报要求，平台管理员都可登记，普通管理员都不可
    const formFlags = async (uid) => {
      const view = await registration(uid);
      return ['progress_report', 'report_cycle', 'report_request'].map((kind) => view.forms.find((form) => form.kind === kind).allowed);
    };
    assert.deepStrictEqual(await formFlags(U.superAdmin), [true, true, true]);
    assert.deepStrictEqual(await formFlags(U.admin), [false, false, false]);
    // 带来源方的代登（entries.js 里单独判断谁能填来源方）：平台管理员用选项里的部门提交，普通管理员填了 400
    const entry = { type: 'note', title: '补录登记', body: '补录线下记录', source_party_id: (await sources(U.superAdmin))[1].id };
    expectErr(await post(U.admin, `/projects/${pid}/entries`, entry), 400, 'SYSBUILD_INVALID_INPUT', '普通管理员填来源方');
    const logged = await post(U.superAdmin, `/projects/${pid}/entries`, entry);
    assert.strictEqual(logged.status, 201, logged.text);
    assert.deepStrictEqual(
      [logged.body.entry.source_party_id, logged.body.entry.operator_user_id, logged.body.entry.operator_identity.is_pm, logged.body.entry.operator_identity.is_admin],
      [source, U.superAdmin, false, true], '代登的来源方是所填部门，操作人与身份快照如实记平台管理员（不是 PM）'
    );

    // 只读的 PM：读侧这两个字段与改动前一样照给（他本来就不能补发、不能登记，只是看得到）
    const roPid = await H.newProject();
    await sqlRun('UPDATE sysbuild_projects SET pm_user_id = ? WHERE id = ?', [U.ro, roPid]);
    assert.deepStrictEqual((await get(U.ro, `/projects/${roPid}`)).body.notify, { send_failed: 0 });
    assert.deepStrictEqual((await get(U.ro, `/projects/${roPid}/entries`)).body.registration.source_choices[0], { id: null, label: 'PM 本人登记' });
  });

  // FB-2z-s4b（365 H1）：平台管理员（编号 1，非成员）本人从头发起立项——8d83cfe3 的浏览器场景守过，本线改成 PM 接口建稿后，接口层补齐这条等价覆盖（前端入口只读服务端标志，标志与端点同源 canActAsPm）。
  //   期望值手写：普通管理员（U.admin）对照一律不能；发送要带 s4a 起必带的页面凭据（显式写：没有活动版本传 null，自动发起分支的草稿来源此刻也没有 → null）。
  test(T_INIT, async () => {
    const pid = await H.newProject();
    await H.seedParty(pid, '补录立项需求部门', U.own, U.del);
    const nodes = await nodesOf(pid);
    const base = `/projects/${pid}/initiation`;
    const notifications = (uid) => get(uid, `${base}/notifications`);
    // 暂存附件 → 建立项依据版本（本人上传，留痕记平台管理员）
    const att = await H.stageAtt(pid, U.superAdmin);
    const basis = await post(U.superAdmin, `/nodes/${nodes.p_initiation.id}/materials/initiation-basis/versions`, { body: '线下立项纪要', attachment_ids: [att] });
    assert.strictEqual(basis.status, 201, basis.text);
    assert.deepStrictEqual((await eventsOf(pid, 'material_version_created')).map((event) => event.operator_id), [U.superAdmin]);
    // 通知面：平台管理员发送标志为真、领导行可发；普通管理员对照为假
    const mine = await notifications(U.superAdmin);
    assert.strictEqual(mine.status, 200, mine.text);
    assert.deepStrictEqual([mine.body.has_basis, mine.body.actions.send_notify], [true, true]);
    assert.strictEqual(mine.body.recipients.find((r) => r.user_id === U.own).can_send, true, '领导行平台管理员可发');
    const plain = await notifications(U.admin);
    assert.strictEqual(plain.status, 200, plain.text);
    assert.strictEqual(plain.body.actions.send_notify, false, '普通管理员发送标志为假');
    assert.strictEqual(plain.body.recipients.find((r) => r.user_id === U.own).can_send, false, '领导行普通管理员不可发');
    const basisVersionId = mine.body.latest_basis_version_id;
    assert.ok(Number.isSafeInteger(basisVersionId) && basisVersionId > 0, '页面核对的依据版本编号');
    const payload = { user_id: U.own, basis_version_id: basisVersionId, expected_package_version_id: null, expected_source_version_id: null };
    denied(await T.apiUnbound(U.admin, 'POST', `/sysbuild${base}/notify`, payload), '普通管理员发送立项通知');
    assert.strictEqual((await sqlAll('SELECT id FROM sysbuild_packages WHERE project_id = ?', [pid])).length, 0, '普通管理员被拒：没有建包');
    // 平台管理员发送：自动建包提交，版本待确认，留痕如实记平台管理员
    const sent = await T.apiUnbound(U.superAdmin, 'POST', `/sysbuild${base}/notify`, payload);
    assert.strictEqual(sent.status, 200, sent.text);
    assert.deepStrictEqual([sent.body.submitted, sent.body.target_user_id, sent.body.package_version.status], [true, U.own, 'pending']);
    const stored = await sqlGet('SELECT v.status FROM sysbuild_package_versions v JOIN sysbuild_packages p ON p.id = v.package_id WHERE p.project_id = ? AND p.type = ?', [pid, 'initiation']);
    assert.strictEqual(stored.status, 'pending');
    assert.deepStrictEqual((await eventsOf(pid, 'package_version_submitted')).map((event) => event.operator_id), [U.superAdmin], '提交留痕的操作人是平台管理员本人');
    assert.strictEqual((await H.tasksOf(sent.body.package_version.id)).length, 1, '领导名下有一条待确认任务');
  });

  test(T_GATE, async () => {
    const rules = require(path.join(T.getModuleDir(), 'rules.js'));
    const pid = await H.newProject();
    const q = { get: sqlGet };
    const opts = { readonlyIds: [6, 11], writeRoles: ['admin', 'publisher', 'user'] };
    const superOf = async (user) => (await rules.loadProjectAccess(q, pid, user, opts)).isSuper;
    const mark = rules.createSuperAdminMarker([1]);
    const pass = (user) => {
      let called = 0;
      mark({ user }, null, () => { called += 1; });
      assert.strictEqual(called, 1, '标记中间件总是放行到下一个');
      return user;
    };
    // 标记只认「经过中间件的那个对象本身」
    const real = { id: 1, role: 'admin' };
    assert.strictEqual(await superOf(real), false, '没经过标记中间件的对象不算');
    pass(real);
    assert.strictEqual(await superOf(real), true);
    assert.strictEqual(await superOf({ ...real }), false, '照着拼出来的对象不算');
    assert.strictEqual(await superOf(Object.assign({ isSuper: true, is_super_admin: true }, { id: 1, role: 'admin' })), false, '自带字段不算');
    for (const [user, label] of [
      [{ id: 1, role: 'user' }, '角色不是 admin'], [{ id: '1', role: 'admin' }, '编号是字符串'],
      [{ id: 2, role: 'admin' }, '不在名单'], [{ id: [1], role: 'admin' }, '编号是数组'],
    ]) assert.strictEqual(await superOf(pass(user)), false, label);
    const demoted = pass({ id: 1, role: 'admin' });
    demoted.role = 'user';
    assert.strictEqual(await superOf(demoted), false, '标记之后角色被改掉也不算');
    const promoted = pass({ id: 1, role: 'user' });
    promoted.role = 'admin';
    assert.strictEqual(await superOf(promoted), false, '经过中间件时不是 admin 就没有登记，之后角色变成 admin 也不算');
    pass(undefined);
    pass(null);
    for (const bad of ['1', [0], [1.5], ['1'], null]) assert.throws(() => rules.createSuperAdminMarker(bad), /正整数数组/);
    assert.deepStrictEqual([Array.from(rules.SUPER_ADMIN_USER_IDS), Object.isFrozen(rules.SUPER_ADMIN_USER_IDS)], [[1], true]);

    // 纯判定：只读账号一票否决；代办不绕过对象状态前置；本人的动作不受影响
    const base = { project: { id: 1, status: 'active' }, isAdmin: true, isSuper: true, isPm: false, isMember: false, isReadonly: false, userId: 1 };
    const readonly = { ...base, isReadonly: true };
    const ordinary = { ...base, isSuper: false };
    const pm = { ...ordinary, isAdmin: false, isPm: true, isMember: true };
    assert.deepStrictEqual([base, readonly, ordinary, pm].map((identity) => rules.canActAsPm(identity)), [true, false, false, true]);
    assert.deepStrictEqual([base, readonly, ordinary, pm].map((identity) => rules.canProxyAsSuperAdmin(identity)), [true, false, false, false]);
    const statusOf = (identity, op, target) => { const verdict = rules.checkOp(op, identity, identity.project, target); return verdict ? verdict.status : 200; };
    const decide = { isRequired: false, currentRevisionId: 1, revisionStatus: 'pending', objectVersionId: 1, objectPending: true, qualificationLoss: null };
    assert.deepStrictEqual([base, readonly, ordinary, pm].map((identity) => statusOf(identity, 'confirm_decide', decide)), [200, 403, 403, 403]);
    assert.strictEqual(statusOf(readonly, 'confirm_decide', { ...decide, isRequired: true }), 200, '只读账号本人的确认不受影响');
    assert.strictEqual(statusOf(base, 'confirm_decide', { ...decide, qualificationLoss: '必需确认人已不是本项目成员，请联系项目经理改发' }), 409);
    assert.strictEqual(statusOf(base, 'confirm_decide', { ...decide, revisionStatus: 'confirmed' }), 409);
    const target = { roundStatus:'pending',voteStatus:'pending',scopeCurrent:true,hasOwner:true,ownVote:false };
    assert.deepStrictEqual([base,readonly,ordinary,pm].map(i=>statusOf(i,'task_confirm_decide',target)),[200,403,403,403]);
    assert.strictEqual(statusOf(readonly,'task_confirm_decide',{...target,ownVote:true}),200, '只读现任负责人可亲自表态');
    for(const invalid of [{hasOwner:false},{hasOwner:undefined},{scopeCurrent:false},{roundStatus:'voided'},{voteStatus:'agree'}]) {
      assert.strictEqual(statusOf(base,'task_confirm_decide',{...target,...invalid}),409,JSON.stringify(invalid));
    }

    // 进度汇报代登（entry_create_dev）：PM 与平台管理员可代登，普通管理员与只读的平台管理员不可
    assert.deepStrictEqual([base, readonly, ordinary, pm].map((identity) => statusOf(identity, 'entry_create_dev', { devPartyId: 5 })), [200, 403, 403, 200]);

    // 令牌里的角色是签发时的快照：库里编号 1 被降级后，仍写着 admin、仍带标记的旧令牌不再是平台管理员；恢复后重新生效
    const setLiveRole = (role) => sqlRun('UPDATE users SET role = ? WHERE id = ?', [role, U.superAdmin]);
    await setLiveRole('user');
    try {
      assert.strictEqual(await superOf(real), false, '库里已降级');
      denied(await api(U.superAdmin, 'PATCH', `/sysbuild/projects/${pid}`, { goal: '降级后不应改动' }), '降级后带旧令牌改基本信息');
      assert.strictEqual((await get(U.superAdmin, `/projects/${pid}`)).body.me.is_super_admin, false);
    } finally {
      await setLiveRole('admin');
    }
    assert.strictEqual(await superOf(real), true, '恢复为 admin 后重新生效');
    assert.strictEqual((await get(U.superAdmin, `/projects/${pid}`)).body.me.is_super_admin, true);
    //   停用的账号同样不算（真实请求在平台鉴权那层就被拦下，这里只核身份读取这一层，用查询替身给出停用状态）
    const disabledQ = { get: (statement, params) => (statement.startsWith('SELECT role, status FROM users') ? Promise.resolve({ role: 'admin', status: 'disabled' }) : sqlGet(statement, params)) };
    assert.strictEqual((await rules.loadProjectAccess(disabledQ, pid, real, opts)).isSuper, false);
    const missingQ = { get: (statement, params) => (statement.startsWith('SELECT role, status FROM users') ? Promise.resolve(undefined) : sqlGet(statement, params)) };
    assert.strictEqual((await rules.loadProjectAccess(missingQ, pid, real, opts)).isSuper, false);

    // 项目状态 × 动作表对平台管理员同样生效
    const nodes = await nodesOf(pid);
    assert.strictEqual((await post(U.admin, `/projects/${pid}/status`, { to: 'terminated', reason: '核对已终止项目的写入限制' })).status, 200);
    expectErr(await post(U.superAdmin, `/nodes/${nodes.p_initiation.id}/materials/initiation-basis/versions`, { body: '终止后补材料' }), 409, 'SYSBUILD_PROJECT_READONLY');
  });

  test(T_CONFIRM, async () => {
    const { pid, pv, task } = await submitInitiation();
    const tid = task.task_id;

    // 普通管理员、PM 都不能代办；普通管理员打开不写浏览记录
    const seen = await H.openTask(U.admin, tid);
    assert.deepStrictEqual([seen.status, seen.body.actions.decide, seen.body.actions.decide_mode], [200, false, null]);
    assert.deepStrictEqual(await viewersOf(pv), []);
    const body = H.decideBodyOf(seen.body, 'confirm');
    denied(await H.decideRaw(U.admin, tid, body), '普通管理员代办确认');
    denied(await H.decideRaw(U.pm, tid, body), 'PM 代办确认');

    // 平台管理员：不进他的「待我确认」；必需确认人本人看过不算他看过，他自己没打开就不能代办；打开写一条他本人的浏览记录
    assert.deepStrictEqual((await get(U.superAdmin, '/my/confirmations')).body.items.filter((item) => item.task_id === tid), []);
    assert.strictEqual((await H.openTask(U.own, tid)).status, 200);
    assert.deepStrictEqual(await viewersOf(pv), [U.own]);
    expectErr(await H.decideRaw(U.superAdmin, tid, body), 409, 'SYSBUILD_NOT_VIEWED');
    assert.deepStrictEqual(await confirmationsOf(pv), []);
    const opened = await H.openTask(U.superAdmin, tid);
    assert.deepStrictEqual([opened.status, opened.body.actions.decide, opened.body.actions.decide_mode], [200, true, 'admin']);
    assert.deepStrictEqual(await viewersOf(pv), [U.own, U.superAdmin]);
    const done = await H.decideRaw(U.superAdmin, tid, body);
    assert.strictEqual(done.status, 200, done.text);
    assert.deepStrictEqual([done.body.decision, done.body.effective, done.body.version.status], ['confirm', true, 'effective']);

    // 留痕：确认记录与事件的操作人是平台管理员，事件另记代的是谁；读侧与确认单标「管理员代办」
    assert.deepStrictEqual(
      await sqlAll('SELECT actor_user_id, method, decision FROM sysbuild_confirmations WHERE task_revision_id = ?', [task.rev_id]),
      [{ actor_user_id: U.superAdmin, method: 'platform', decision: 'confirm' }]
    );
    assert.deepStrictEqual(
      (await eventsOf(pid, 'confirmation_recorded')).map((event) => [event.operator_id, payloadOf(event).by_super_admin, payloadOf(event).on_behalf_of_user_id]),
      [[U.superAdmin, true, U.own]]
    );
    const after = await H.openTask(U.pm, tid);
    assert.deepStrictEqual(after.body.confirmations.map((row) => [row.actor_user_id, row.by_admin_proxy]), [[U.superAdmin, true]]);
    assert.strictEqual(after.body.revision.status, 'confirmed');
    const again = await H.openTask(U.superAdmin, tid);
    assert.deepStrictEqual([again.body.actions.decide, again.body.actions.decide_mode], [false, null]);
    assert.deepStrictEqual(await viewersOf(pv), [U.own, U.superAdmin], '修订已处理后再打开不再写浏览记录');
    const sheet = await get(U.pm, `/package-versions/${pv}/confirmation-sheet`);
    assert.strictEqual(sheet.status, 200);
    assert.ok(sheet.text.includes('（管理员代办）'), '确认单标管理员代办');

    // 对照：必需确认人本人确认，不标代办
    const own = await submitInitiation();
    const ownOpened = await H.openTask(U.own, own.task.task_id);
    assert.deepStrictEqual([ownOpened.body.actions.decide, ownOpened.body.actions.decide_mode], [true, 'self']);
    assert.strictEqual((await H.decideRaw(U.own, own.task.task_id, H.decideBodyOf(ownOpened.body, 'confirm'))).status, 200);
    assert.deepStrictEqual((await H.openTask(U.pm, own.task.task_id)).body.confirmations.map((row) => [row.actor_user_id, row.by_admin_proxy]), [[U.own, false]]);
    const ownEvent = payloadOf((await eventsOf(own.pid, 'confirmation_recorded'))[0]);
    assert.deepStrictEqual([Object.hasOwn(ownEvent, 'by_super_admin'), Object.hasOwn(ownEvent, 'on_behalf_of_user_id')], [false, false]);
    assert.strictEqual((await get(U.pm, `/package-versions/${own.pv}/confirmation-sheet`)).text.includes('管理员代办'), false);

    // 平台管理员本人就是必需确认人：按本人确认记，不标代办
    const mine = await submitInitiation(U.superAdmin);
    const mineOpened = await H.openTask(U.superAdmin, mine.task.task_id);
    assert.deepStrictEqual([mineOpened.body.actions.decide, mineOpened.body.actions.decide_mode], [true, 'self']);
    assert.strictEqual((await H.decideRaw(U.superAdmin, mine.task.task_id, H.decideBodyOf(mineOpened.body, 'confirm'))).status, 200);
    assert.deepStrictEqual((await H.openTask(U.pm, mine.task.task_id)).body.confirmations.map((row) => [row.actor_user_id, row.by_admin_proxy]), [[U.superAdmin, false]]);
    assert.strictEqual(Object.hasOwn(payloadOf((await eventsOf(mine.pid, 'confirmation_recorded'))[0]), 'by_super_admin'), false);

    // 代办不绕过对象状态前置：必需确认人的任职失效后不能代办、打开也不留浏览记录；PM 改发后旧修订不能再提交，重新打开才能代办新修订
    const moved = await submitInitiation();
    const movedTid = moved.task.task_id;
    const before = await H.openTask(U.superAdmin, movedTid);
    assert.strictEqual(before.body.actions.decide, true);
    assert.deepStrictEqual(await viewersOf(moved.pv), [U.superAdmin]);
    const staleBody = H.decideBodyOf(before.body, 'confirm');
    const swapped = await api(U.pm, 'PUT', `/sysbuild/parties/${moved.party.party}/people`, {
      leader_user_id: U.cand, representative_user_id: U.del, expected_appointment_id: moved.party.apt, expected_delegation_id: moved.party.dlg, reason: '核对任职失效后的代办',
    });
    assert.strictEqual(swapped.status, 200, swapped.text);
    const lost = await H.openTask(U.superAdmin, movedTid);
    assert.deepStrictEqual([lost.body.revision.status, lost.body.actions.decide, lost.body.actions.decide_mode], ['pending', false, null]);
    assert.deepStrictEqual(await viewersOf(moved.pv), [U.superAdmin], '此刻不能代办的任务，打开不再写浏览记录');
    const refused = await H.decideRaw(U.superAdmin, movedTid, staleBody);
    expectErr(refused, 409, 'SYSBUILD_STATE');
    assert.strictEqual(refused.body.message, '必需确认人所依据的领导任职已不再生效，请联系项目经理改发');
    assert.deepStrictEqual(await confirmationsOf(moved.pv), []);
    // 改发也是 PM 的动作：平台管理员不接管直接改发，普通管理员被拒
    denied(await post(U.admin, `/confirm-tasks/${movedTid}/reissue`, { reason: '领导换人后改发' }), '普通管理员改发');
    const reissued = await post(U.superAdmin, `/confirm-tasks/${movedTid}/reissue`, { reason: '领导换人后改发' });
    assert.strictEqual(reissued.status, 200, reissued.text);
    expectErr(await H.decideRaw(U.superAdmin, movedTid, staleBody), 409, 'SYSBUILD_TASK_SUPERSEDED');
    // 浏览证据的口径：按「操作人 + 对象版本」认，且打开时间不早于本修订创建（秒级）。把改发前的那次浏览拨到更早，
    //   用新修订号直接提交就没有有效浏览了，须重新打开；同一对象版本下不同任务共用同一人的浏览记录是既有规则，不在这里收紧。
    await sqlRun("UPDATE sysbuild_views SET opened_at = '2000-01-01 00:00:00' WHERE object_version_id = ? AND user_id = ?", [moved.pv, U.superAdmin]);
    expectErr(await H.decideRaw(U.superAdmin, movedTid, { ...staleBody, revision_id: reissued.body.revision.id }), 409, 'SYSBUILD_NOT_VIEWED');
    assert.deepStrictEqual(await confirmationsOf(moved.pv), []);
    const fresh = await H.openTask(U.superAdmin, movedTid);
    assert.deepStrictEqual([fresh.body.revision.id, fresh.body.actions.decide_mode], [reissued.body.revision.id, 'admin']);
    const freshBody = H.decideBodyOf(fresh.body, 'confirm');
    expectErr(await H.decideRaw(U.superAdmin, movedTid, { ...freshBody, object_version_id: moved.pv + 100000 }), 409, 'SYSBUILD_VERSION_CHANGED');
    assert.strictEqual((await H.decideRaw(U.superAdmin, movedTid, freshBody)).status, 200);
    assert.deepStrictEqual(await sqlAll('SELECT actor_user_id, view_id FROM sysbuild_confirmations WHERE object_version_id = ?', [moved.pv]), [{ actor_user_id: U.superAdmin, view_id: fresh.body.view_id }]);
    assert.deepStrictEqual(
      (await eventsOf(moved.pid, 'confirmation_recorded')).map((event) => [event.operator_id, payloadOf(event).by_super_admin, payloadOf(event).on_behalf_of_user_id, payloadOf(event).view_id]),
      [[U.superAdmin, true, U.cand, fresh.body.view_id]], '代的是改发后的现任领导，事件引用的是重新打开的那次浏览'
    );

    // 代办异议沿用本人的处理：修订记录异议、版本仍待确认，实际表态人可手动知会 PM。
    //   知会按用途、所指修订、收件人逐项核对（用途 decision_objected，ref_id = 修订编号）
    const objectionNotices = (projectId, revisionId) => sqlAll("SELECT recipient_user_id FROM sysbuild_send_intents WHERE project_id = ? AND purpose = 'decision_objected' AND ref_id = ? ORDER BY id", [projectId, revisionId]);
    for (const [decision, status] of [['object', 'objected'], ['reject', 'rejected']]) {
      const disputed = await submitInitiation();
      const outcome = await H.openAndDecide(U.superAdmin, disputed.task.task_id, decision);
      assert.strictEqual(outcome.status, 200, outcome.text);
      assert.deepStrictEqual([outcome.body.decision, outcome.body.revision.status, outcome.body.effective, outcome.body.version.status], [decision, status, false, 'pending']);
      assert.deepStrictEqual(await confirmationsOf(disputed.pv), [{ actor_user_id: U.superAdmin, decision }]);
      assert.deepStrictEqual(
        (await eventsOf(disputed.pid, 'confirmation_recorded')).map((event) => [event.operator_id, payloadOf(event).decision, payloadOf(event).by_super_admin, payloadOf(event).on_behalf_of_user_id]),
        [[U.superAdmin, decision, true, U.own]]
      );
      assert.deepStrictEqual(await objectionNotices(disputed.pid,disputed.task.rev_id), [], '代办异议只留痕，通知须显式操作');
      denied(await post(U.own,'/confirm-revisions/'+disputed.task.rev_id+'/notify-objection'),'被代办人不能代替实际操作人发信');
      const manual=await post(U.superAdmin,'/confirm-revisions/'+disputed.task.rev_id+'/notify-objection');
      assert.strictEqual(manual.status,200,manual.text);
      assert.deepStrictEqual(await objectionNotices(disputed.pid, disputed.task.rev_id), [{ recipient_user_id: U.pm }], '代办的' + decision + '照常知会 PM');
    }

    // 平台管理员接管成为 PM 后代办异议：知会的去重按实际操作人，不给自己发
    const taken = await submitInitiation();
    const takeover = await post(U.superAdmin, `/projects/${taken.pid}/pm`, { pm_user_id: U.superAdmin, reason: '核对接管后代办的知会' });
    assert.strictEqual(takeover.status, 200, takeover.text);
    const takenOpened = await H.openTask(U.superAdmin, taken.task.task_id);
    assert.strictEqual(takenOpened.body.actions.decide_mode, 'admin', '兼任 PM 仍是代办，不是本人确认');
    assert.strictEqual((await H.decideRaw(U.superAdmin, taken.task.task_id, H.decideBodyOf(takenOpened.body, 'reject'))).status, 200);
    assert.deepStrictEqual(await confirmationsOf(taken.pv), [{ actor_user_id: U.superAdmin, decision: 'reject' }]);
    expectErr(await post(U.superAdmin,'/confirm-revisions/'+taken.task.rev_id+'/notify-objection'),409,'SYSBUILD_STATE','PM 不给本人发送异议知会');
    assert.deepStrictEqual(await objectionNotices(taken.pid, taken.task.rev_id), [], '自己就是 PM 时不再知会自己');
  });

  test(T_WORK, async () => {
    const pid = await H.newProject();
    await seedDev(pid);
    const demand = await H.seedParty(pid,'原需求部门',U.own,U.del);
    await addMember(pid,U.superAdmin);
    await startDev(pid);
    const task = await newTask(pid,U.pm,{assignee_user_id:U.x2});
    const impact = (uid,rev,body) => post(uid,'/tasks/'+task.id+'/impact',{expected_rev:rev,work_hours:4,...body});
    for (const [uid,allowed] of [[U.superAdmin,true],[U.pm,true],[U.x2,true],[U.admin,false]]) {
      assert.strictEqual((await taskOf(uid,task.id)).actions.impact, allowed);
    }
    denied(await impact(U.admin,1), '普通管理员填报影响');
    for (const uid of [U.pm,U.superAdmin]) {
      expectErr(await impact(uid,1),400,'SYSBUILD_EVIDENCE_REQUIRED','代填必须附开发方截图');
    }
    const before = await sqlGet('SELECT rev,work_hours,impact_by FROM sysbuild_tasks WHERE id=?',[task.id]);
    assert.deepStrictEqual([before.rev,before.work_hours,before.impact_by],[1,null,null]);
    const evidence=await screenshot(pid,U.superAdmin);
    const changed=await impact(U.superAdmin,1,{attachment_ids:[evidence]});
    assert.strictEqual(changed.status,200,changed.text);
    const ev = (await eventsOf(pid,'task_impact_reported'))[0];
    assert.deepStrictEqual([ev.operator_id,payloadOf(ev).by_proxy,payloadOf(ev).attachment_ids],[U.superAdmin,true,[evidence]]);
    const binding=await sqlGet('SELECT owner_type,owner_id FROM sysbuild_attachment_bindings WHERE attachment_id=?',[evidence]);
    assert.deepStrictEqual([binding.owner_type,binding.owner_id],['task_impact',task.id]);
    assert.strictEqual((await sqlGet('SELECT COUNT(*) AS n FROM sysbuild_send_intents WHERE project_id=?',[pid])).n,0);
    const hasTodo=async(uid,kind,id)=>(await get(uid,'/my/todo')).body.items[kind].some(x=>x.work_task_id===id);
    assert.strictEqual(await hasTodo(U.pm,'task_classify',task.id),true);
    assert.strictEqual(await hasTodo(U.superAdmin,'task_classify',task.id),false,'代办能力不计入平台管理员本人待办');
    assert.strictEqual((await taskOf(U.superAdmin,task.id)).actions.classify,true);
    const classification={expected_rev:2,disposition:'now',kind:'bug',scope_impact:'in_scope'};
    denied(await post(U.admin,'/tasks/'+task.id+'/classify',classification),'普通管理员定性');
    const classified=await post(U.superAdmin,'/tasks/'+task.id+'/classify',classification);
    assert.strictEqual(classified.status,200,classified.text);
    denied(await post(U.admin,'/tasks/'+task.id+'/result',{expected_rev:3,status:'done'}),'普通管理员直接完成');
    const done=await post(U.superAdmin,'/tasks/'+task.id+'/result',{expected_rev:3,status:'done'});
    assert.strictEqual(done.status,200,done.text);
    const stored=await sqlGet('SELECT classified_by,resolved_by,handle_status FROM sysbuild_tasks WHERE id=?',[task.id]);
    assert.deepStrictEqual([stored.classified_by,stored.resolved_by,stored.handle_status],[U.superAdmin,U.superAdmin,'done']);

    // 接管后是现任 PM，开发影响仍应按实际填报人留痕。
    const taken = await H.newProject();
    await seedDev(taken);
    await startDev(taken);
    const delegated = await newTask(taken, U.pm, { assignee_user_id: U.x2 });
    const takeover = await post(U.superAdmin, '/projects/' + taken + '/pm', {pm_user_id:U.superAdmin, reason:'核对接管后的代填资格'});
    assert.strictEqual(takeover.status,200,takeover.text);
    const impactPath = '/tasks/' + delegated.id + '/impact';
    const body = {expected_rev:delegated.rev, work_hours:2};
    expectErr(await post(U.superAdmin, impactPath, body),400,'SYSBUILD_EVIDENCE_REQUIRED');
    const image = await screenshot(taken,U.superAdmin);
    const recorded = await post(U.superAdmin,impactPath,{...body, attachment_ids:[image]});
    assert.strictEqual(recorded.status,200,recorded.text);
    assert.strictEqual(payloadOf((await eventsOf(taken,'task_impact_reported'))[0]).by_proxy,true);
    assert.strictEqual((await sqlGet('SELECT COUNT(*) AS n FROM sysbuild_send_intents WHERE project_id=?',[taken])).n,0);

    await H.produceEffectiveOverall(pid);
    const pending=await openCutIn(pid,[demand]);
    const flags=async uid=>latestRound(await taskOf(uid,pending.id)).votes[0].can_decide;
    assert.deepStrictEqual([await flags(U.superAdmin),await flags(U.admin),await flags(U.pm),await flags(U.del)],[true,false,false,true]);
    assert.ok(await hasTodo(U.del,'task_confirm',pending.id));
    assert.strictEqual(await hasTodo(U.superAdmin,'task_confirm',pending.id),false);
    denied(await vote(U.admin,pending,demand),'普通管理员代办确认');
    const revoked=await post(U.pm,'/delegations/'+demand.dlg+'/revoke',{reason:'核对没有现任负责人的代办'});
    assert.strictEqual(revoked.status,200,revoked.text);
    assert.strictEqual(await flags(U.superAdmin),false);
    expectErr(await proxy(pending,demand),409,'SYSBUILD_STATE','没有现任负责人');
    const row=latestRound(await taskOf(U.superAdmin,pending.id)).votes[0];
    assert.deepStrictEqual([row.status,row.decided_by],['pending',null]);
  });

  test(T_CUT, async () => {
    const pid = await H.newProject();
    await seedDev(pid);
    const first = await H.seedParty(pid, '原需求部门甲', U.own, U.del);
    const second = await H.seedParty(pid, '原需求部门乙', U.m1, U.m2);
    await H.produceEffectiveOverall(pid);
    const open = () => openCutIn(pid,[first,second]);
    const waiting = await open();
    const missing = await vote(U.superAdmin,waiting,first);
    expectErr(missing,400,'SYSBUILD_INVALID_INPUT','代办缺少授权编号');
    assert.strictEqual(missing.body.field,'expected_delegation_id');
    const agreed1 = await proxy(waiting,first);
    assert.strictEqual(agreed1.status,200,agreed1.text);
    const afterFirst = latestRound(agreed1.body.task);
    assert.strictEqual(afterFirst.status,'pending');
    assert.deepStrictEqual(afterFirst.votes.map(v=>[v.party_id,v.status,v.decided_by]),[[first.party,'agree',U.superAdmin],[second.party,'pending',null]]);
    const agreed2=await vote(U.m2,agreed1.body.task,second);
    assert.strictEqual(agreed2.status,200,agreed2.text);
    assert.deepStrictEqual([agreed2.body.task.close_kind,latestRound(agreed2.body.task).status],['scope_removed','agreed']);
    const trace=(await eventsOf(pid,'task_vote_decided')).map(e=>[e.operator_id,payloadOf(e).by_proxy,payloadOf(e).responsible_user_id,payloadOf(e).delegation_id]);
    assert.deepStrictEqual(trace,[[U.superAdmin,true,U.del,first.dlg],[U.m2,false,U.m2,second.dlg]]);

    const reopened=await open();
    const switched=await api(U.pm,'PUT','/sysbuild/parties/'+second.party+'/people',{
      leader_user_id:U.m1,representative_user_id:U.cand2,expected_appointment_id:second.apt,
      expected_delegation_id:second.dlg,reason:'核实代办期间换人',
    });
    assert.strictEqual(switched.status,200,switched.text);
    expectErr(await proxy(reopened,second),409,'SYSBUILD_STATE','不能沿用已经换任的代办授权');
    const past=latestRound(await taskOf(U.superAdmin,waiting.id)).votes;
    assert.deepStrictEqual(past.map(v=>[v.by_proxy,v.responsible_user_id_at_decision,v.decided_by_name]),[
      [true,U.del,await nameOf(U.superAdmin)],[false,U.m2,await nameOf(U.m2)]
    ], '换任后仍按当时授权显示原两部门的代办和本人表态');
    const fresh=await taskOf(U.superAdmin,reopened.id);
    const target=latestRound(fresh).votes.find(v=>v.party_id===second.party);
    assert.deepStrictEqual([target.status,target.decided_by,target.responsible_user_id],['pending',null,U.cand2]);
    assert.notStrictEqual(target.responsible_delegation_id,second.dlg);
    const deniedVote = await proxy(fresh,second,'object',{expected_delegation_id:target.responsible_delegation_id,text:'线下会议已否决'});
    assert.strictEqual(deniedVote.status,200,deniedVote.text);
    assert.strictEqual(deniedVote.body.task.disposition,null);
    const rejected=latestRound(deniedVote.body.task);
    assert.strictEqual(rejected.status,'declined');
    assert.deepStrictEqual(rejected.votes.map(v=>[v.status,v.decided_by,v.decision_text]),[['pending',null,null],['object',U.superAdmin,'线下会议已否决']]);
    const last=payloadOf((await eventsOf(pid,'task_vote_decided')).at(-1));
    assert.deepStrictEqual([last.by_proxy,last.responsible_user_id,last.delegation_id,last.text],[true,U.cand2,target.responsible_delegation_id,'线下会议已否决']);
  });

  test(T_SELF, async () => {
    const pid = await H.newProject();
    await seedDev(pid,U.superAdmin);
    await startDev(pid);
    const item=await newTask(pid);
    const evaluated=await post(U.superAdmin,'/tasks/'+item.id+'/impact',{expected_rev:item.rev,work_hours:3});
    assert.strictEqual(evaluated.status,200,evaluated.text);
    const self=payloadOf((await eventsOf(pid,'task_impact_reported'))[0]);
    assert.deepStrictEqual([evaluated.body.task.impact_by,self.by_proxy,self.attachment_ids],[U.superAdmin,false,[]]);
    assert.strictEqual((await sqlGet('SELECT count(*) AS n FROM sysbuild_send_intents WHERE project_id=?',[pid])).n,0);

    const other=await H.newProject();
    const mine=await H.seedParty(other,'本人负责的需求部门',U.own,U.superAdmin);
    await H.produceEffectiveOverall(other);
    const pending=await openCutIn(other,[mine]);
    const view=latestRound(await taskOf(U.superAdmin,pending.id)).votes[0];
    assert.deepStrictEqual([view.can_decide,view.responsible_user_id],[true,U.superAdmin]);
    expectErr(await proxy(pending,mine),409,'SYSBUILD_STATE','本人不按代办表单表态');
    const own=await vote(U.superAdmin,pending,mine);
    assert.strictEqual(own.status,200,own.text);
    const voted=latestRound(own.body.task).votes[0];
    assert.deepStrictEqual([voted.status,voted.decided_by,voted.delegation_id],['agree',U.superAdmin,mine.dlg]);
    const fact=payloadOf((await eventsOf(other,'task_vote_decided'))[0]);
    assert.deepStrictEqual([fact.by_proxy,fact.responsible_user_id,fact.delegation_id],[false,U.superAdmin,mine.dlg]);
  });

  test(T_RO, async () => {
    // 平台管理员同时在只读名单里：只读一票否决，PM 的动作与三类代办经真实端点都被拒。只读名单是服务端常量，只有进程内夹具能临时改。
    const kit = T.getReadonlyKit();
    if (!kit) return T.skip;
    const waiting = await submitInitiation();
    const nodes = await nodesOf(waiting.pid);
    const pid = await H.newProject();
    await seedDev(pid);
    const demand = await H.seedParty(pid, '只读场景的需求部门', U.own, U.del);
    await H.produceEffectiveOverall(pid);
    const cut = await openCutIn(pid, [demand]);
    const assessing = await newTask(pid);

    const body = H.decideBodyOf((await H.openTask(U.pm, waiting.task.task_id)).body, 'confirm');
    const goalOf = async () => (await sqlGet('SELECT goal FROM sysbuild_projects WHERE id = ?', [waiting.pid])).goal;
    const versionCount = async () => (await sqlGet('SELECT COUNT(*) AS n FROM sysbuild_material_versions v JOIN sysbuild_materials m ON m.id = v.material_id WHERE m.node_id = ?', [nodes.p_initiation.id])).n;
    const edit = { goal: '只读场景：移出名单后才应写入' };
    const matAtt = await H.stageAtt(waiting.pid, U.superAdmin, 'c');
    const material = { body: '只读场景：移出名单后才应上传', attachment_ids: [matAtt] };
    const evidence=await screenshot(pid,U.superAdmin);
    const assessment={expected_rev:assessing.rev,work_hours:1,attachment_ids:[evidence]};

    const [goalBefore, versionsBefore] = [await goalOf(), await versionCount()];
    const selfPid=await H.newProject();
    const selfParty=await H.seedParty(selfPid,'平台管理员本人所在部门',U.own,U.superAdmin);
    await H.produceEffectiveOverall(selfPid);
    const selfPending=await openCutIn(selfPid,[selfParty]);
    kit.add(U.superAdmin);
    try {
      const me = (await get(U.superAdmin, `/projects/${waiting.pid}`)).body;
      assert.deepStrictEqual([me.me.is_super_admin, me.me.is_readonly, me.actions.edit_basics, me.actions.add_member], [true, true, false, false]);
      denied(await api(U.superAdmin, 'PATCH', `/sysbuild/projects/${waiting.pid}`, edit), '只读的平台管理员改基本信息');
      denied(await post(U.superAdmin, `/nodes/${nodes.p_initiation.id}/materials/initiation-basis/versions`, material), '只读的平台管理员上传材料');
      assert.deepStrictEqual([await goalOf(), await versionCount()], [goalBefore, versionsBefore], '被拒的请求没有写入');
      // 直接完成（codex 370 建议）：只读的平台管理员标志为假，预览与执行都被拒
      assert.strictEqual((await get(U.superAdmin, `/projects/${waiting.pid}/plan`)).body.nodes.find((n) => n.id === nodes.p_initiation.id).actions.admin_complete, false);
      denied(await get(U.superAdmin, `/nodes/${nodes.p_initiation.id}/admin-complete-preview`), '只读的平台管理员预览直接完成');
      denied(await post(U.superAdmin, `/nodes/${nodes.p_initiation.id}/admin-complete`, { actual_end: '2026-09-29', reason: '只读场景' }), '只读的平台管理员直接完成');
      assert.strictEqual((await sqlGet('SELECT status FROM sysbuild_nodes WHERE id = ?', [nodes.p_initiation.id])).status, 'not_started', '被拒的直接完成没有写入');
      const opened = await H.openTask(U.superAdmin, waiting.task.task_id);
      assert.deepStrictEqual([opened.body.actions.decide, opened.body.actions.decide_mode], [false, null]);
      assert.deepStrictEqual(await viewersOf(waiting.pv), [], '只读的平台管理员打开不留浏览记录');
      denied(await H.decideRaw(U.superAdmin, waiting.task.task_id, body), '只读的平台管理员代办确认');
      assert.deepStrictEqual(await confirmationsOf(waiting.pv), []);
      assert.deepStrictEqual([latestRound(await taskOf(U.superAdmin,cut.id)).votes[0].can_decide,(await taskOf(U.superAdmin,assessing.id)).actions.impact],[false,false]);
      denied(await proxy(cut,demand),'只读的平台管理员代办表态');
      denied(await post(U.superAdmin,'/tasks/'+assessing.id+'/impact',assessment),'只读的平台管理员填报影响');
      assert.deepStrictEqual(await sqlAll('SELECT status,decided_by FROM sysbuild_task_confirm_votes WHERE round_id=?',[latestRound(cut).id]),[{status:'pending',decided_by:null}]);
      assert.strictEqual((await sqlGet('SELECT rev FROM sysbuild_tasks WHERE id=?',[assessing.id])).rev,1);
      const own=await vote(U.superAdmin,selfPending,selfParty);
      assert.strictEqual(own.status,200,own.text);
      const selfVote=latestRound(own.body.task).votes[0];
      assert.deepStrictEqual([selfVote.decided_by,selfVote.by_proxy],[U.superAdmin,false],'P2：只读账号亲自确认本部门，不作为管理员代办');

    } finally {
      kit.remove(U.superAdmin);
    }
    // 对照：移出只读名单后，同样的五个请求都能做并落库（证明上面被拒是因为只读，不是别的前置）
    assert.strictEqual((await api(U.superAdmin, 'PATCH', `/sysbuild/projects/${waiting.pid}`, edit)).status, 200);
    assert.strictEqual((await post(U.superAdmin, `/nodes/${nodes.p_initiation.id}/materials/initiation-basis/versions`, material)).status, 201);
    assert.deepStrictEqual([await goalOf(), await versionCount()], [edit.goal, versionsBefore + 1]);
    const reopened = await H.openTask(U.superAdmin, waiting.task.task_id);
    assert.strictEqual(reopened.body.actions.decide, true);
    assert.strictEqual((await H.decideRaw(U.superAdmin, waiting.task.task_id, H.decideBodyOf(reopened.body, 'confirm'))).status, 200);
    assert.deepStrictEqual(await confirmationsOf(waiting.pv), [{ actor_user_id: U.superAdmin, decision: 'confirm' }]);
    assert.strictEqual((await proxy(cut,demand)).status,200);
    const impact=await post(U.superAdmin,'/tasks/'+assessing.id+'/impact',assessment);
    assert.strictEqual(impact.status,200,impact.text);
    assert.strictEqual((await sqlGet('SELECT rev FROM sysbuild_tasks WHERE id=?',[assessing.id])).rev,2);

  });

  test(T_DIRECT, async () => {
    const pid = await H.newProject('outsource');
    const nodes = await nodesOf(pid);
    const direct = (uid, key, body) => post(uid, `/nodes/${nodes[key].id}/admin-complete`, body);
    const preview = (uid, key) => get(uid, `/nodes/${nodes[key].id}/admin-complete-preview`);
    const intents = async () => (await sqlGet('SELECT COUNT(*) AS n FROM sysbuild_send_intents WHERE project_id = ?', [pid])).n;
    const d = new Date();
    // 进程内夹具固定注入「今天」（todayProvider），以它为准；实例模式取本地日期
    const todayStr = (T.getFixedToday && T.getFixedToday()) || (d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'));
    const flagOf = async (uid, key) => (await get(uid, `/projects/${pid}/plan`)).body.nodes.find((n) => n.template_key === key).actions.admin_complete;
    // 标志与执行同源：只有平台管理员为真；PM、普通管理员为假且执行 403
    assert.deepStrictEqual([await flagOf(U.superAdmin, 'p_initiation'), await flagOf(U.pm, 'p_initiation'), await flagOf(U.admin, 'p_initiation')], [true, false, false]);
    const body = { actual_start: '2026-09-01', actual_end: '2026-09-29', reason: '按线下 OA 审批补录立项' };
    denied(await direct(U.pm, 'p_initiation', body), 'PM 直接完成');
    denied(await direct(U.admin, 'p_initiation', body), '普通管理员直接完成');
    denied(await preview(U.pm, 'p_initiation'), 'PM 预览直接完成');
    denied(await preview(U.admin, 'p_initiation'), '普通管理员预览直接完成');
    const pv0 = await preview(U.superAdmin, 'p_initiation');
    assert.strictEqual(pv0.status, 200, pv0.text);
    assert.deepStrictEqual([pv0.body.same_day_only, pv0.body.actual_start, pv0.body.last_close_event_id], [false, null, null]);
    // 参数：说明必填、完成日期不晚于今天、实际开始不晚于完成日期
    const bad = async (b, field, label) => { const r = await direct(U.superAdmin, 'p_initiation', b); expectErr(r, 400, 'SYSBUILD_INVALID_INPUT', label); assert.strictEqual(r.body.field, field, label); };
    await bad({ actual_end: '2026-09-29' }, 'reason', '缺说明');
    await bad({ reason: '补录' }, 'actual_end', '普通阶段缺完成日期');
    await bad({ actual_end: '2099-01-01', reason: '补录' }, 'actual_end', '完成日期在未来');
    await bad({ actual_start: '2026-10-01', actual_end: '2026-09-29', reason: '补录' }, 'actual_start', '开始晚于完成');
    expectErr(await direct(U.superAdmin, 'p_initiation', { ...body, expected_node_event_id: 999999 }), 409, 'SYSBUILD_STATE', '页面所见的收口事件不符');
    assert.strictEqual((await sqlGet('SELECT status FROM sysbuild_nodes WHERE id = ?', [nodes.p_initiation.id])).status, 'not_started', '被拒的请求不改状态');

    // 未开始、必做事项未完成的立项阶段：直接完成，实际日期按填写，跳过的条件写进事件，不发通知
    const intents0 = (await sqlGet('SELECT COUNT(*) AS n FROM sysbuild_send_intents WHERE project_id = ?', [pid])).n;
    const done = await direct(U.superAdmin, 'p_initiation', { ...body, expected_node_event_id: null });
    assert.strictEqual(done.status, 200, done.text);
    assert.deepStrictEqual([done.body.node.status, done.body.node.actual_start, done.body.node.actual_end], ['closed', '2026-09-01', '2026-09-29']);
    const closedEv = await eventsOf(pid, 'node_closed');
    assert.strictEqual(closedEv.length, 1);
    assert.strictEqual(closedEv[0].operator_id, U.superAdmin);
    const p0 = payloadOf(closedEv[0]);
    assert.deepStrictEqual([p0.actual_date, p0.via, p0.from, p0.reason], ['2026-09-29', 'admin_direct', 'not_started', '按线下 OA 审批补录立项']);
    assert.deepStrictEqual(p0.skipped_blockers.map((b) => [b.source, b.code]), [['close', 'REQUIRED_CARDS_INCOMPLETE']]);
    assert.deepStrictEqual(p0.skipped_blockers, pv0.body.skipped_blockers, '预览与写入同一份跳过清单');
    assert.ok(/立项依据/.test(p0.skipped_blockers[0].message), p0.skipped_blockers[0].message);
    assert.strictEqual((await sqlGet('SELECT COUNT(*) AS n FROM sysbuild_send_intents WHERE project_id = ?', [pid])).n, intents0, '直接完成不发通知');
    expectErr(await direct(U.superAdmin, 'p_initiation', body), 409, 'SYSBUILD_STATE', '已完成的阶段再直接完成');
    assert.strictEqual(await flagOf(U.superAdmin, 'p_initiation'), false);

    // 进行中、已有实际开始的阶段：填了别的实际开始就追加一条更正
    assert.strictEqual((await post(U.superAdmin, `/nodes/${nodes.b_design.id}/start`)).status, 200);
    const design = await direct(U.superAdmin, 'b_design', { actual_start: '2026-10-01', actual_end: '2026-10-10', reason: '设计稿 10 月已确认' });
    assert.strictEqual(design.status, 200, design.text);
    assert.deepStrictEqual([design.body.node.status, design.body.node.actual_start, design.body.node.actual_end], ['closed', '2026-10-01', '2026-10-10']);
    assert.deepStrictEqual(await sqlAll("SELECT kind, actual_date, corrects_kind FROM sysbuild_node_schedule_records WHERE node_id = ? AND kind IN ('actual_correct', 'actual_end') ORDER BY id", [nodes.b_design.id]),
      [{ kind: 'actual_correct', actual_date: '2026-10-01', corrects_kind: 'actual_start' }, { kind: 'actual_end', actual_date: '2026-10-10', corrects_kind: null }]);
    assert.strictEqual(payloadOf((await eventsOf(pid, 'node_closed'))[1]).from, 'in_progress');

    // 正式上线里程碑：只能记当天（codex 370 M-2）；预览列出上线条件（M-3）；同时记本批正式上线（批次 规划中 → 已上线）
    const batch = await H.defaultBatchId(pid);
    assert.strictEqual((await sqlGet('SELECT status FROM sysbuild_batches WHERE id = ?', [batch])).status, 'planning');
    const pvTrial = await preview(U.superAdmin, 'b_trial');
    assert.strictEqual(pvTrial.status, 200, pvTrial.text);
    assert.strictEqual(pvTrial.body.same_day_only, true);
    assert.ok(pvTrial.body.skipped_blockers.some((b) => b.source === 'golive'), '预览列出上线条件：' + JSON.stringify(pvTrial.body.skipped_blockers));
    await (async () => { const r = await direct(U.superAdmin, 'b_trial', { actual_end: '2026-11-30', reason: '试运行结束补录' }); expectErr(r, 400, 'SYSBUILD_INVALID_INPUT', '里程碑记历史日期'); assert.strictEqual(r.body.field, 'actual_end'); })();
    const intents1 = await intents();
    const trial = await direct(U.superAdmin, 'b_trial', { reason: '试运行结束补录' }); // 省略完成日期：服务端取当天（codex 372 M-3）
    assert.strictEqual(trial.status, 200, trial.text);
    assert.strictEqual(await intents(), intents1, '里程碑直接完成不发通知');
    assert.deepStrictEqual(payloadOf((await eventsOf(pid, 'node_closed')).at(-1)).skipped_blockers, pvTrial.body.skipped_blockers, '里程碑预览与写入同一份跳过清单');
    assert.strictEqual((await sqlGet('SELECT status FROM sysbuild_batches WHERE id = ?', [batch])).status, 'live');
    assert.deepStrictEqual(await sqlAll('SELECT kind, created_by FROM sysbuild_golive_events WHERE batch_id = ?', [batch]), [{ kind: 'golive', created_by: U.superAdmin }]);
    assert.deepStrictEqual((await eventsOf(pid, 'batch_status_changed')).map(payloadOf).map((p) => [p.from, p.to, p.via]), [['planning', 'live', 'admin_direct']]);
    assert.strictEqual((await eventsOf(pid, 'golive_recorded')).length, 1);
    // 撤销上线后再直接完成：记 regolive，与正常上线同判定（codex 370 M-1）
    const revoked = await post(U.superAdmin, `/batches/${batch}/revoke-golive`, { reason: '用例撤销上线后再直接完成' });
    assert.strictEqual(revoked.status, 200, revoked.text);
    const again = await direct(U.superAdmin, 'b_trial', { actual_end: todayStr, reason: '撤销后重新补录上线' });
    assert.strictEqual(again.status, 200, again.text);
    assert.deepStrictEqual((await sqlAll('SELECT kind FROM sysbuild_golive_events WHERE batch_id = ? ORDER BY id', [batch])).map((r) => r.kind), ['golive', 'revoke', 'regolive']);
    assert.strictEqual(payloadOf((await eventsOf(pid, 'golive_recorded')).at(-1)).kind, 'regolive');

    // 结项：只能记当天；项目同时标为已结项，事件带结构化来源；之后其余阶段因项目状态被拒
    await (async () => { const r = await direct(U.superAdmin, 'p_closing', { actual_end: '2026-12-01', reason: '结项补录' }); expectErr(r, 400, 'SYSBUILD_INVALID_INPUT', '结项记历史日期'); assert.strictEqual(r.body.field, 'actual_end'); })();
    const intents2 = await intents();
    // 结项不传完成日期：服务端在写入时取当天（codex 371 M-1）
    const closing = await direct(U.superAdmin, 'p_closing', { reason: '结项补录' });
    assert.strictEqual(closing.status, 200, closing.text);
    assert.strictEqual((await sqlGet("SELECT actual_date FROM sysbuild_node_schedule_records WHERE node_id = (SELECT id FROM sysbuild_nodes WHERE project_id = ? AND template_key = 'p_closing' AND batch_id IS NULL) AND kind = 'actual_end' ORDER BY id DESC LIMIT 1", [pid])).actual_date, todayStr, '结项完成日期取当天');
    assert.strictEqual(await intents(), intents2, '结项直接完成不发通知');
    assert.strictEqual((await sqlGet('SELECT status FROM sysbuild_projects WHERE id = ?', [pid])).status, 'closed');
    assert.deepStrictEqual((await eventsOf(pid, 'project_status_changed')).map(payloadOf).map((p) => [p.from, p.to, p.via, p.closing_node_id]), [['active', 'closed', 'admin_direct', nodes.p_closing.id]]);
    expectErr(await direct(U.superAdmin, 'b_test', { actual_end: '2026-12-01', reason: '补录' }), 409, 'SYSBUILD_PROJECT_READONLY', '已结项后直接完成');
  });

  test(T_RECORD, async () => {
    const pid = await H.newProject();
    const nodes = await nodesOf(pid);
    const nid = nodes.p_initiation.id;
    assert.strictEqual((await post(U.pm,'/nodes/'+nid+'/start')).status,200);
    const mkTask = async (title) => { const r = await post(U.pm, `/nodes/${nid}/tasks`, { title, assignee_user_id: U.pm, planned_on: '2026-12-31' }); assert.strictEqual(r.status, 201, r.text); return r.body.task; };

    const pendingIntent = async (refType, refId) => (await sqlRun("INSERT INTO sysbuild_send_intents (project_id, purpose, ref_type, ref_id, recipient_user_id) VALUES (?, 'work_task_notify', ?, ?, ?)", [pid, refType, refId, U.pm])).lastID;
    const intentRow = (id) => sqlGet('SELECT status, last_error FROM sysbuild_send_intents WHERE id = ?', [id]);
    const timeline = async () => { const r = await get(U.superAdmin, `/projects/${pid}/events?limit=100`); assert.strictEqual(r.status, 200, r.text); return r.body.items; };
    const remove = (uid, kind, id, title, reason = '导入时多建了一条', rev = 1) => post(uid, '/' + kind + '/' + id + '/remove', {reason,expected_title:title,...(kind==='tasks' ? {expected_rev:rev} : {})});
    const todoOf = async (uid) => (await get(uid, '/my/todo')).body.items;

    // ── 任务 ──
    const t1 = await mkTask('导入时多出的一条任务');
    const flags = async (uid) => { const a = (await get(uid, `/tasks/${t1.id}`)).body.task.actions; return [a.admin_edit, a.admin_remove]; };
    assert.deepStrictEqual([await flags(U.superAdmin), await flags(U.pm), await flags(U.admin)], [[true, true], [false, false], [false, false]], '标志只对平台管理员为真');
    const ti = await pendingIntent('work_task', t1.id);
    denied(await remove(U.pm, 'tasks', t1.id, t1.title), 'PM 移除任务');
    denied(await remove(U.admin, 'tasks', t1.id, t1.title), '普通管理员移除任务');
    expectErr(await remove(U.superAdmin, 'tasks', t1.id, '别的标题'), 409, 'SYSBUILD_STATE', '页面所见的标题不符');
    expectErr(await post(U.superAdmin, `/tasks/${t1.id}/remove`, { expected_title: t1.title }), 400, 'SYSBUILD_INVALID_INPUT', '缺原因');
    expectErr(await post(U.superAdmin, `/tasks/${t1.id}/remove`, { reason: '导入时多建了一条' }), 400, 'SYSBUILD_INVALID_INPUT', '缺页面所见的标题');
    assert.ok((await todoOf(U.pm)).work_task.some((item) => item.work_task_id === t1.id), '移除前在办理人待办里');
    const submission=await post(U.pm,'/tasks/'+t1.id+'/submit-review',{expected_rev:t1.rev,text:'已完成并提交真实复核。'});
    assert.strictEqual(submission.status,200,submission.text);
    const submitted=submission.body.task;
    const ri=await pendingIntent('task_review_submission',submitted.review.latest_submission.event_id);
    expectErr(await remove(U.superAdmin,'tasks',t1.id,t1.title,'旧版本',t1.rev),409,'SYSBUILD_STATE');
    const rmTask = await remove(U.superAdmin,'tasks',t1.id,t1.title,'导入时多建了一条',submitted.rev);
    assert.strictEqual(rmTask.status, 200, rmTask.text);
    assert.strictEqual((await get(U.superAdmin, `/tasks/${t1.id}`)).status, 404, '详情按不存在');
    assert.ok(!(await get(U.pm, `/projects/${pid}/tasks`)).body.tasks.some((t) => t.id === t1.id), '列表不再出现');
    assert.ok(!(await todoOf(U.pm)).work_task.some((item) => item.work_task_id === t1.id), '待办不再出现');
    assert.strictEqual((await remove(U.superAdmin, 'tasks', t1.id, t1.title)).status, 404, '再次移除按不存在');
    expectErr(await post(U.pm,'/tasks/'+t1.id+'/withdraw',{expected_rev:submitted.rev,reason:'移除后不能再办理'}),404,'SYSBUILD_NOT_FOUND');
    assert.deepStrictEqual(await intentRow(ti), { status: 'sent', last_error: '无需发送：任务已被平台管理员移除' }, '在途通知记为无需发送');
    assert.strictEqual((await sqlGet('SELECT COUNT(*) AS n FROM sysbuild_tasks WHERE id = ?', [t1.id])).n, 1, '原行保留，不物理删除');

    // ── 登记 ──
    const eid = (await sqlRun("INSERT INTO sysbuild_entries (project_id, node_id, type, operator_user_id, operator_identity_snapshot, period, title, body) VALUES (?, ?, 'note', ?, '{}', 'process', '导入多出的登记', '导入多出的登记正文')", [pid, nid, U.pm])).lastID;
    const entryFlag = async (uid) => (await get(uid, `/entries/${eid}`)).body.can_admin_remove;
    assert.deepStrictEqual([await entryFlag(U.superAdmin), await entryFlag(U.pm)], [true, false]);
    denied(await remove(U.pm, 'entries', eid, '导入多出的登记'), 'PM 移除登记');
    assert.strictEqual((await remove(U.superAdmin, 'entries', eid, '导入多出的登记')).status, 200);
    assert.strictEqual((await get(U.pm, `/entries/${eid}`)).status, 404);
    const entryList = await get(U.pm, `/projects/${pid}/entries`);
    assert.strictEqual(entryList.status, 200, entryList.text);
    assert.ok(!entryList.body.entries.some((e) => e.id === eid), '登记列表不再出现');

    // ── 留痕：被移除对象自己的事件不再出现在全部记录，项目上各留一条 ──
    const removedEvents = (await eventsOf(pid,'record_removed')).map(payloadOf);
    assert.deepStrictEqual(removedEvents.map(p=>[p.object_type,p.object_id,p.title,p.reason]),[
      ['work_task',t1.id,t1.title,'导入时多建了一条'],['entry',eid,'导入多出的登记','导入时多建了一条'],
    ]);
    const items = await timeline();
    const gone = new Set(['work_task:'+t1.id,'entry:'+eid]);
    assert.deepStrictEqual(items.filter(e=>gone.has(e.object_type+':'+e.object_id)).map(e=>e.event_type),['record_removed','record_removed']);
    const skipped=items.filter(e=>e.object_type==='send_intent'&&e.event_type==='send_intent_attempted');
    assert.deepStrictEqual(skipped.map(e=>e.object_id).sort((x,y)=>x-y),[ti,ri].sort((x,y)=>x-y));
    assert.ok(skipped.every(e=>!Object.hasOwn(e,'payload_json')&&!/导入时多出/.test(e.label||'')));
    assert.ok(items.some(e=>e.event_type==='record_removed'&&e.label==='移除任务「'+t1.title+'」（原编号 #'+t1.id+'），原因：导入时多建了一条'));
    const guarded=await H.newProject();
    const party=await H.seedParty(guarded,'待确认部门',U.own,U.del);
    await H.produceEffectiveOverall(guarded);
    const pending=await openCutIn(guarded,[party]);
    const tryRemove=task=>remove(U.superAdmin,'tasks',task.id,task.title,'审批尚在核对',task.rev);
    assert.strictEqual((await taskOf(U.superAdmin,pending.id)).actions.admin_remove,false);
    expectErr(await tryRemove(pending),409,'SYSBUILD_STATE','确认中的事项不能隐藏');
    const agreed=await vote(U.del,pending,party);
    assert.strictEqual(agreed.status,200,agreed.text);
    assert.strictEqual((await taskOf(U.superAdmin,pending.id)).actions.admin_remove,false);
    expectErr(await tryRemove(agreed.body.task),409,'SYSBUILD_STATE','已计入范围账的事项不能隐藏');
    assert.strictEqual((await eventsOf(guarded,'record_removed')).length,0);

  });

  test(T_EDIT, async () => {
    const pid = await H.newProject();
    const nodes = await nodesOf(pid);
    assert.strictEqual((await post(U.pm,'/nodes/'+nodes.p_initiation.id+'/start')).status,200);
    const created = await post(U.pm, `/nodes/${nodes.p_initiation.id}/tasks`, { title: '导入时标题写错的任务', assignee_user_id: U.pm, planned_on: '2026-12-31' });
    assert.strictEqual(created.status, 201, created.text);
    const task = created.body.task;
    const expected = { title: task.title, assignee_user_id: task.assignee_user_id, planned_on: task.planned_on };
    const edit = (uid, body, rev = task.rev) => post(uid, `/tasks/${task.id}/admin-edit`, { ...body,expected_rev:rev });
    denied(await edit(U.pm, { title: '新标题', reason: '改标题', expected }), 'PM 编辑任务');
    denied(await edit(U.admin, { title: '新标题', reason: '改标题', expected }), '普通管理员编辑任务');
    expectErr(await edit(U.superAdmin, { title: '新标题', reason: '改标题', expected: { ...expected, planned_on: null } }), 409, 'SYSBUILD_STATE', '页面所见的原值不符');
    expectErr(await edit(U.superAdmin, { title: '新标题', reason: '改标题', expected: { title: task.title } }), 400, 'SYSBUILD_INVALID_INPUT', '原值缺字段');
    expectErr(await edit(U.superAdmin, { title: '新标题', expected }), 400, 'SYSBUILD_INVALID_INPUT', '缺原因');
    expectErr(await edit(U.superAdmin, { title: task.title, reason: '没改', expected }), 400, 'SYSBUILD_INVALID_INPUT', '没有改动');
    expectErr(await edit(U.superAdmin, { assignee_user_id: U.x1, reason: '换人', expected }), 400, 'SYSBUILD_INVALID_INPUT', '负责人不是本项目成员');
    const assignees = (await get(U.superAdmin, `/tasks/${task.id}`)).body.assignees.map((a) => a.id);
    assert.ok(assignees.includes(U.pm), '详情给平台管理员负责人候选');
    assert.deepStrictEqual((await get(U.admin, `/tasks/${task.id}`)).body.assignees, [], '普通管理员没有指派权也没有编辑权');
    const ok = await edit(U.superAdmin, { title: '按线下排期补录的任务', planned_on: '2027-01-15', reason: '导入时标题与日期写错', expected });
    assert.strictEqual(ok.status, 200, ok.text);
    assert.deepStrictEqual([ok.body.task.title, ok.body.task.planned_on, ok.body.task.assignee_user_id], ['按线下排期补录的任务', '2027-01-15', U.pm]);
    const [ev] = (await eventsOf(pid, 'work_task_admin_edited')).map(payloadOf);
    assert.deepStrictEqual(ev, { changes: { title: { from: '导入时标题写错的任务', to: '按线下排期补录的任务' }, planned_on: { from: '2026-12-31', to: '2027-01-15' } }, reason: '导入时标题与日期写错', by_super_admin: true });
    expectErr(await edit(U.superAdmin, { title: '再改', reason: '再改', expected },ok.body.task.rev), 409, 'SYSBUILD_STATE', '用旧原值再改');
    // 换办理人成功（codex 371 M-7）：待办转到新办理人；原办理人待发的任务通知记为无需发送，发给别人的不动；不自动给新办理人生成通知
    await addMember(pid, U.x2, { party: await addParty(pid, '补录开发组', 'dev') });
    const other = U.x2;
    assert.ok((await get(U.superAdmin, `/tasks/${task.id}`)).body.assignees.some((a) => a.id === other), '新成员进负责人候选');
    const t2 = (await post(U.pm, `/nodes/${nodes.p_initiation.id}/tasks`, { title: '要换人的任务', assignee_user_id: U.pm, planned_on: '2026-12-31' })).body.task;
    const intentTo = async (uid) => (await sqlRun("INSERT INTO sysbuild_send_intents (project_id, purpose, ref_type, ref_id, recipient_user_id) VALUES (?, 'work_task_notify', 'work_task', ?, ?)", [pid, t2.id, uid])).lastID;
    const oldIntent = await intentTo(U.pm);
    // 原办理人另有一条发送失败、已试过两次的通知（codex 372 L-2）：换人后同样记为无需发送，尝试次数不变
    const failedIntent = await intentTo(U.pm);
    await sqlRun("UPDATE sysbuild_send_intents SET status = 'failed', attempts = 2, last_error = '钉钉接口超时' WHERE id = ?", [failedIntent]);
    const keptIntent = await intentTo(other);
    const intentCount = async () => (await sqlGet('SELECT COUNT(*) AS n FROM sysbuild_send_intents WHERE project_id = ?', [pid])).n;
    const countBefore = await intentCount();
    const todoHas = async (uid) => (await get(uid, '/my/todo')).body.items.work_task.some((item) => item.work_task_id === t2.id);
    assert.deepStrictEqual([await todoHas(U.pm), await todoHas(other)], [true, false], '换人前在原办理人待办');
    const swap2 = await post(U.superAdmin, `/tasks/${t2.id}/admin-edit`, { expected_rev:t2.rev, assignee_user_id: other, reason: '实际由另一位同事办理', expected: { title: t2.title, assignee_user_id: U.pm, planned_on: t2.planned_on } });
    assert.strictEqual(swap2.status, 200, swap2.text);
    assert.strictEqual(swap2.body.task.assignee_user_id, other);
    assert.deepStrictEqual([await todoHas(U.pm), await todoHas(other)], [false, true], '待办转到新办理人');
    assert.deepStrictEqual(await sqlGet('SELECT status, last_error FROM sysbuild_send_intents WHERE id = ?', [oldIntent]), { status: 'sent', last_error: '无需发送：任务已改由他人办理' }, '原办理人的待发通知不再外发');
    assert.deepStrictEqual(await sqlGet('SELECT status, attempts, last_error FROM sysbuild_send_intents WHERE id = ?', [failedIntent]), { status: 'sent', attempts: 2, last_error: '无需发送：任务已改由他人办理' }, '发送失败的通知同样不再重试，尝试次数不变');
    const skipEvents = (await eventsOf(pid, 'send_intent_attempted')).map(payloadOf).filter((p) => p.via === 'admin_record');
    assert.deepStrictEqual(skipEvents.map((p) => [p.intent_id, p.outcome, p.from_status, p.attempts_after]).sort((a, b) => a[0] - b[0]), [[oldIntent, 'skipped', 'pending', 0], [failedIntent, 'skipped', 'failed', 2]], '每条各留一条跳过事件');
    assert.deepStrictEqual(await sqlGet('SELECT status, last_error FROM sysbuild_send_intents WHERE id = ?', [keptIntent]), { status: 'pending', last_error: null }, '发给别人的通知不动');
    assert.strictEqual(await intentCount(), countBefore, '不自动给新办理人生成通知');
    const swapEv = (await eventsOf(pid, 'work_task_admin_edited')).map(payloadOf).find((p) => p.changes.assignee_user_id);
    assert.deepStrictEqual([swapEv.changes.assignee_user_id.from, swapEv.changes.assignee_user_id.to, swapEv.changes.assignee_user_id.skipped_intents], [U.pm, other, 2]);
    // 已提交复核的任务不能换人
    const t3 = (await post(U.pm, `/nodes/${nodes.p_initiation.id}/tasks`, { title: '已提交复核的任务', assignee_user_id: U.pm, planned_on: '2026-12-31' })).body.task;
    const sub = await post(U.pm, `/tasks/${t3.id}/submit-review`, { expected_rev:t3.rev,text: '已按线下记录核对完毕，请复核导入结果。' });
    assert.strictEqual(sub.status, 200, sub.text);
    expectErr(await post(U.superAdmin, `/tasks/${t3.id}/admin-edit`, { expected_rev:sub.body.task.rev,assignee_user_id: other, reason: '换人', expected: { title: t3.title, assignee_user_id: U.pm, planned_on: t3.planned_on } }), 409, 'SYSBUILD_STATE', '复核已提交时换人');
    // 已有结果的任务不能换负责人
    const done = await post(U.pm, `/tasks/${task.id}/result`, { status:'done',expected_rev:ok.body.task.rev,text:'已完成' });
    assert.strictEqual(done.status, 200, done.text);
    const after = { title: '按线下排期补录的任务', assignee_user_id: U.pm, planned_on: '2027-01-15' };
    expectErr(await edit(U.superAdmin, { assignee_user_id: U.superAdmin, reason: '换人', expected: after },done.body.task.rev), 409, 'SYSBUILD_STATE', '已完成的任务换负责人');

  });
}

const mutation = (id, expect, file, from, to) => ({ id: '平台管理员 ' + id, expect: Array.isArray(expect) ? expect : [expect], edits: [{ file, from, to }] });
const SUPER_ADMIN_MUTATIONS = [
  mutation('名单多出一个 admin 账号', [T_PM, T_GATE], 'rules.js', 'const SUPER_ADMIN_USER_IDS = Object.freeze([1]);', 'const SUPER_ADMIN_USER_IDS = Object.freeze([1, 2]);'),
  // 直接完成（2026-12-08）
  mutation('PM 也能直接完成', T_DIRECT, 'rules.js', "  node_admin_complete: Object.freeze({\n    can: canProxyAsSuperAdmin,", "  node_admin_complete: Object.freeze({\n    can: canActAsPm,"),
  mutation('直接完成允许未来日期', T_DIRECT, 'plan.js', "if (endGiven !== null && endGiven > today()) throw invalid('完成日期不能晚于今天', 'actual_end');", ''),
  mutation('直接完成不留跳过的条件', T_DIRECT, 'plan.js', "via: 'admin_direct', from, reason, skipped_blockers: skipped,", "via: 'admin_direct', from, reason, skipped_blockers: [],"),
  mutation('直接完成不写实际开始更正', T_DIRECT, 'plan.js', '} else if (startDay !== null && startDay !== prevStart) {', '} else if (false) {'),
  mutation('里程碑直接完成不记批次上线', T_DIRECT, 'plan.js', "UPDATE sysbuild_batches SET status = 'live' WHERE id = ? AND status = ?", 'UPDATE sysbuild_batches SET status = status WHERE id = ? AND status = ?'),
  mutation('结项直接完成不关项目', T_DIRECT, 'plan.js', "const closing = node.template_key === 'p_closing' && node.batch_id === null;\n      if (sameDayOnly", 'const closing = false;\n      if (sameDayOnly'),
  // codex 370 修复批
  mutation('撤销后直接完成仍记首次上线', T_DIRECT, 'plan.js', "goliveKind = last !== null && last.kind === 'revoke' ? 'regolive' : 'golive';", "goliveKind = 'golive';"),
  mutation('里程碑与结项可记历史日期', T_DIRECT, 'plan.js', 'if (sameDayOnly && endDay !== businessDay) throw', 'if (false) throw'),
  mutation('预览不列上线条件', T_DIRECT, 'plan.js', "if (node.is_golive_milestone === 1 && batch) for (const b of await goliveCore.goliveBlockersOf(q, batch)) skipped.push(pick('golive')(b));", 'void batch;'),
  mutation('预览不核权限', [T_DIRECT, T_RO], 'plan.js', "      rules.assertOp('node_admin_complete', access, access.project, nodeTarget(node, batch, recs, null));\n      return {", '      return {'),
  mutation('直接结项事件不带来源', T_DIRECT, 'plan.js', ", via: 'admin_direct', closing_node_id: nid });", ' });'),
  mutation('直接完成不核页面所见的收口事件', T_DIRECT, 'plan.js', "throw stateError('阶段的收口 / 重开记录已变化，请刷新后核对再完成');\n      }\n      const sameDayOnly", "void 0;\n      }\n      const sameDayOnly"),
  mutation('所有 admin 角色都算平台管理员', [T_PM, T_GATE], 'rules.js', 'const marked = isAdmin && isSuperAdminUser(user);', 'const marked = isAdmin;'),
  // FB-2z-s4b（365 H1）：发送立项通知的权限单独收窄为 PM（平台管理员不再能本人发起立项）；只有「平台管理员本人发起立项」用例（T_INIT）守它
  mutation('发送立项通知收窄为 PM', T_INIT, 'rules.js', '  initiation_notify_send: Object.freeze({\n    can: canActAsPm,', '  initiation_notify_send: Object.freeze({\n    can: (i) => !i.isReadonly && i.isPm === true,'),
  mutation('不按库里此刻的角色与状态再核', T_GATE, 'rules.js', "const isSuper = marked && !!live && live.role === 'admin' && live.status === 'active';", 'const isSuper = marked;'),
  mutation('库里已停用的账号仍算平台管理员', T_GATE, 'rules.js', "const isSuper = marked && !!live && live.role === 'admin' && live.status === 'active';", "const isSuper = marked && !!live && live.role === 'admin';"),
  mutation('库里查不到账号仍算平台管理员', T_GATE, 'rules.js', "const isSuper = marked && !!live && live.role === 'admin' && live.status === 'active';", "const isSuper = marked && (!live || (live.role === 'admin' && live.status === 'active'));"),
  // 平台角色有两层核对：标记中间件登记前查一次，loadProjectAccess 读身份时再查一次（isAdmin &&）。
  //   只去掉中间件那层：由「经过中间件时不是 admin、之后角色变成 admin」的断言判红；只去掉读身份那层：由「标记之后角色被改掉」的断言判红（下面的「标记后不再核对角色」）。
  mutation('标记不查平台角色', T_GATE, 'rules.js', "user.role === 'admin' && Number.isSafeInteger(user.id) && allowed.has(user.id)", 'Number.isSafeInteger(user.id) && allowed.has(user.id)'),
  { id: '平台管理员 标记与身份读取都不查平台角色', expect: [T_GATE], edits: [
    { file: 'rules.js', from: "user.role === 'admin' && Number.isSafeInteger(user.id) && allowed.has(user.id)", to: 'Number.isSafeInteger(user.id) && allowed.has(user.id)' },
    { file: 'rules.js', from: 'const marked = isAdmin && isSuperAdminUser(user);', to: 'const marked = isSuperAdminUser(user);' },
  ] },
  mutation('标记把编号强转成数字', T_GATE, 'rules.js', 'Number.isSafeInteger(user.id) && allowed.has(user.id)) SUPER_ADMIN_USERS.add(user);', 'allowed.has(Number(user.id))) SUPER_ADMIN_USERS.add(user);'),
  mutation('标记后不再核对角色', T_GATE, 'rules.js', 'const marked = isAdmin && isSuperAdminUser(user);', 'const marked = isSuperAdminUser(user);'),
  mutation('名单参数不校验', T_GATE, 'rules.js', 'if (!Array.isArray(ids) || ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) throw', 'if (false) throw'),
  mutation('平台管理员不能做 PM 的动作', T_PM, 'rules.js', '  if (identity.isReadonly) return false;\n  return !!(identity.isPm || identity.isSuper === true);', '  if (identity.isReadonly) return false;\n  return !!identity.isPm;'),
  mutation('代办没有只读否决', [T_GATE, T_RO], 'rules.js', 'return !!(identity.isSuper === true && !identity.isReadonly);', 'return identity.isSuper === true;'),
  mutation('做 PM 的动作时只读否决不管平台管理员', [T_GATE, T_RO], 'rules.js', '  if (identity.isReadonly) return false;\n  return !!(identity.isPm || identity.isSuper === true);', '  if (identity.isReadonly && identity.isSuper !== true) return false;\n  return !!(identity.isPm || identity.isSuper === true);'),
  mutation('PM 也能代办确认', [T_CONFIRM, T_GATE], 'rules.js', 't.isRequired === true || canProxyAsSuperAdmin(identity),', 't.isRequired === true || canProxyAsSuperAdmin(identity) || identity.isPm === true,'),
  mutation('普通管理员也能代办确认', [T_CONFIRM, T_GATE], 'rules.js', 't.isRequired === true || canProxyAsSuperAdmin(identity),', 't.isRequired === true || canProxyAsSuperAdmin(identity) || (identity.isAdmin && !identity.isReadonly),'),
  mutation('代办确认被去掉', [T_CONFIRM, T_GATE], 'rules.js', 't.isRequired === true || canProxyAsSuperAdmin(identity),', 't.isRequired === true,'),
  mutation('平台管理员打开不写浏览记录', T_CONFIRM, 'confirm.js', "c.latest.status === 'pending' : rules.opAllowed('confirm_decide', c.access, c.access.project, target);", "c.latest.status === 'pending' : false;"),
  mutation('不能代办时打开也写浏览记录', T_CONFIRM, 'confirm.js', "c.latest.status === 'pending' : rules.opAllowed('confirm_decide', c.access, c.access.project, target);", "c.latest.status === 'pending' : rules.canProxyAsSuperAdmin(c.access) && c.latest.status === 'pending';"),
  mutation('浏览记录不核对操作人', T_CONFIRM, 'confirm.js', "'SELECT id, frozen_attachment_set FROM sysbuild_views WHERE user_id = ? AND object_type = ? AND object_version_id = ? AND opened_at >= ? ORDER BY id DESC LIMIT 1',\n        [uid, c.task.object_type,", "'SELECT id, frozen_attachment_set FROM sysbuild_views WHERE object_type = ? AND object_version_id = ? AND opened_at >= ? ORDER BY id DESC LIMIT 1',\n        [c.task.object_type,"),
  mutation('代办的浏览记录不设时间下限', T_CONFIRM, 'confirm.js', "'SELECT id, frozen_attachment_set FROM sysbuild_views WHERE user_id = ? AND object_type = ? AND object_version_id = ? AND opened_at >= ? ORDER BY id DESC LIMIT 1',\n        [uid, c.task.object_type, c.task.object_version_id, c.latest.created_at]", "'SELECT id, frozen_attachment_set FROM sysbuild_views WHERE user_id = ? AND object_type = ? AND object_version_id = ? ORDER BY id DESC LIMIT 1',\n        [uid, c.task.object_type, c.task.object_version_id]"),

  mutation('代办确认的事件不记代办', T_CONFIRM, 'confirm.js', "...(proxied ? { by_super_admin: true, on_behalf_of_user_id: c.requiredUserId } : {}),", ''),
  mutation('本人确认也记成代办', T_CONFIRM, 'confirm.js', 'const proxied = c.requiredUserId !== uid;', 'const proxied = true;'),
  mutation('读侧代办标识恒假', T_CONFIRM, 'confirm-core.js', 'return Number(row.actor_user_id) !== Number(row.required_user_id);', 'return false;'),
  mutation('读侧代办标识恒真', T_CONFIRM, 'confirm-core.js', 'return Number(row.actor_user_id) !== Number(row.required_user_id);', 'return true;'),
  mutation('确认页方式标志不区分代办', T_CONFIRM, 'confirm.js', "body.actions.decide_mode = target.isRequired ? 'self' : 'admin';", "body.actions.decide_mode = 'self';"),
  mutation('确认单不标代办', T_CONFIRM, 'confirmation-sheet.js', "${c.by_admin_proxy === true ? '（管理员代办）' : ''}", ''),
  mutation('确认单全部标代办', T_CONFIRM, 'confirmation-sheet.js', "c.by_admin_proxy === true ? '（管理员代办）' : ''", "'（管理员代办）'"),
  mutation('身份卡不报平台管理员', T_PM, 'projects.js', 'is_super_admin: identity.isSuper === true,', 'is_super_admin: false,'),
  mutation('来源方第一项不按身份写', T_PM, 'entries.js', "label: identity.isPm === true ? 'PM 本人登记' : '管理员本人登记'", "label: 'PM 本人登记'"),
  mutation('事项代填未记录实际提交身份', T_WORK, 'work.js', 'by_proxy:proxy,attachment_ids:ids', 'by_proxy:false,attachment_ids:ids'),
  mutation('本人是开发负责人仍算代办影响', T_SELF, 'work.js', 'const proxy = uid !== task.assignee_user_id && !developer;', 'const proxy = uid !== task.assignee_user_id;'),
  mutation('代办对象换任仍接受旧授权', T_CUT, 'task-confirm-api.js', 'delegation !== owner.delegationId', 'false'),
  mutation('只读管理员代办也允许', T_GATE, 'rules.js', 't.ownVote === true || canProxyAsSuperAdmin(identity),', 't.ownVote === true || identity.isSuper,'),
  mutation('本人确认错误地要求非只读', T_RO, 'rules.js', 't.ownVote === true || canProxyAsSuperAdmin(identity),', '(t.ownVote === true && !identity.isReadonly) || canProxyAsSuperAdmin(identity),'),
  mutation('本人表态错误接受代办对象', T_SELF, 'task-confirm-api.js', 'if (ownVote ? delegation !== null : delegation !== owner.delegationId)', 'if (!ownVote && delegation !== owner.delegationId)'),
  mutation('表态历史丢失代办标记', T_CUT, 'task-rounds.js', 'vote.by_proxy = decision.by_proxy === 1;', 'vote.by_proxy = false;'),
  mutation('用现任负责人覆盖历史确认人', T_CUT, 'task-rounds.js', 'vote.responsible_user_id_at_decision = decision.original_user;', 'vote.responsible_user_id_at_decision = vote.responsible_user_id;'),
  mutation('任务管理员改派绕过待复核和终态限制', T_EDIT, 'work.js', "rules.assertOp('task_assign', identity, identity.project, taskTarget(task));", ''),
  mutation('移除任务忽略待确认轮次', T_RECORD, 'task-facts.js', "if (pending) return '任务正在等待需求部门确认，不能移除';", ''),

  mutation('只读 PM 不给发送失败条数', T_PM, 'projects.js', 'if (identity.isPm === true || rules.canActAsPm(identity)) detail.notify =', 'if (rules.canActAsPm(identity)) detail.notify ='),
  mutation('只读 PM 不给来源选项', T_PM, 'entries.js', 'const sources = identity.isPm === true || rules.canActAsPm(identity) ?', 'const sources = rules.canActAsPm(identity) ?'),
  mutation('平台管理员不能带来源方代登', T_PM, 'entries.js', "if (!rules.canActAsPm(identity)) throw invalid('只有项目经理代登时可以填写来源方', 'source_party_id');", "if (identity.isPm !== true) throw invalid('只有项目经理代登时可以填写来源方', 'source_party_id');"),

  mutation('移除不限平台管理员', T_RECORD, 'rules.js', "  record_remove: Object.freeze({\n    can: canProxyAsSuperAdmin,", "  record_remove: Object.freeze({\n    can: canActAsPm,"),
  mutation('任务读取不排除已移除', T_RECORD, 'work.js', "const loadTask = (q, id) => q.get(taskColumnQuery + ' WHERE t.id = ?' + removals.notRemovedSql('t', 'work_task'), [id]);", "const loadTask = (q, id) => q.get(taskColumnQuery + ' WHERE t.id = ?', [id]);"),
  mutation('任务列表不排除已移除', T_RECORD, 'work.js', "' WHERE t.project_id = ? AND (? IS NULL OR t.node_id = ?)' + removals.notRemovedSql('t', 'work_task') + ' ORDER BY t.id DESC'", "' WHERE t.project_id = ? AND (? IS NULL OR t.node_id = ?) ORDER BY t.id DESC'"),

  mutation('移除不跳过在途通知', T_RECORD, 'record-admin.js', "const skipped = await skipOpenIntents(q, user, row.project_id, type, id, `${TYPE_LABEL[type]}已被平台管理员移除`);", 'const skipped = 0;'),

  mutation('移除不核页面所见的标题', T_RECORD, 'record-admin.js', "if ((row.title ?? null) !== input.expectedTitle) throw invalidState(`这条${TYPE_LABEL[type]}已被修改，请刷新后再操作`, 'expected_title');", ''),

  mutation('全部记录仍列被移除对象的事件', T_RECORD, 'projects.js', "AND (sysbuild_events.event_type = 'record_removed' OR NOT EXISTS (SELECT 1 FROM sysbuild_events rr WHERE rr.event_type = 'record_removed' AND rr.object_type = sysbuild_events.object_type AND rr.object_id = sysbuild_events.object_id))", "AND 1 = 1"),
  mutation('移除痕不记在对象上', T_RECORD, 'record-admin.js', "projectId: row.project_id, objectType: type, objectId: id, eventType: removals.REMOVED,", "projectId: row.project_id, objectType: 'project', objectId: row.project_id, eventType: removals.REMOVED,"),
  mutation('登记读取不排除已移除', T_RECORD, 'entries.js', "FROM sysbuild_entries WHERE id = ?${removals.notRemovedSql('sysbuild_entries', 'entry')}`, [eid]);", "FROM sysbuild_entries WHERE id = ?`, [eid]);"),
  mutation('登记列表不排除已移除', T_RECORD, 'entries.js', "WHERE ${conds.join(' AND ')}${removals.notRemovedSql('sysbuild_entries', 'entry')} ORDER BY id DESC`", "WHERE ${conds.join(' AND ')} ORDER BY id DESC`"),

  mutation('移除痕不写明对象', T_RECORD, 'projects.js', "if (event.event_type === 'record_removed') {", "if (false) {"),
  mutation('编辑任务不限平台管理员', T_EDIT, 'rules.js', "  work_task_admin_edit: Object.freeze({\n    can: canProxyAsSuperAdmin,", "  work_task_admin_edit: Object.freeze({\n    can: canActAsPm,"),
  mutation('编辑任务不核原值', T_EDIT, 'work.js', "if (fields.some((f) => !sameValue(expected[f], task[f]))) throw invalidState('这条任务已被修改，请刷新后再改', 'expected');", ''),

  mutation('换负责人不核项目成员', T_EDIT, 'work.js', "if (!candidate.length) throw invalid('任务负责人须是本项目可办理的成员或项目经理', 'assignee_user_id');", "if (!candidate.length) candidate.push({ name: null });"),
  mutation('编辑任务不留改前改后', T_EDIT, 'work.js', "'work_task_admin_edited', { changes, reason, by_super_admin: true }", "'work_task_admin_edited', { reason, by_super_admin: true }"),

  // codex 371 修复批（12-09）
  mutation('普通阶段可省略完成日期', T_DIRECT, 'plan.js', "if (endGiven === null && !sameDayOnly) throw invalid('须填写完成日期', 'actual_end');", ''),
  mutation('结项省略日期时不取当天', T_DIRECT, 'plan.js', 'const endDay = endGiven === null ? businessDay : endGiven;', "const endDay = endGiven === null ? '2026-01-01' : endGiven;"),

  mutation('换人不清原办理人的通知', T_EDIT, 'work.js', "changes.assignee_user_id.skipped_intents = await intentSkip.skipIntents(q, user, task.project_id, stale, '任务已改由他人办理');", 'changes.assignee_user_id.skipped_intents = 1;'),
  mutation('换人清掉发给别人的通知', T_EDIT, 'work.js', '.filter((it) => it.recipient_user_id === task.assignee_user_id);', '.filter(() => true);'),

  mutation('全部记录藏起跳过的通知事件', T_RECORD, 'projects.js', "AND (sysbuild_events.event_type = 'record_removed' OR NOT EXISTS", "AND sysbuild_events.object_type <> 'send_intent' AND (sysbuild_events.event_type = 'record_removed' OR NOT EXISTS"),

];

module.exports = { defineSuperAdminCases, SUPER_ADMIN_MUTATIONS };

'use strict';

const rules = require('./rules');
const work = require('./work-core');

const LABELS = {
  pm_pending: '待 PM 处理', dev_review: '待开发评估', lead_review: '待开发负责人评估',
  pm_review: '待 PM 复核', confirming: '待需求方确认', todo: '待办理',
  in_review: '待验收', rework: '退回重改', done: '已完成', closed: '已关闭',
};

async function devAssigneesOf(q, project, options, userId = null) {
  const rows = await q.all(
    `SELECT DISTINCT u.id, u.role, COALESCE(u.display_name, u.username) AS name
       FROM users u JOIN sysbuild_members m ON m.user_id = u.id
      WHERE m.project_id = ? AND ${rules.MEMBER_ACTIVE_SQL} AND u.status = 'active'
        AND u.id <> ? AND (? IS NULL OR u.id = ?) ORDER BY name, u.id`,
    [project.id, project.pm_user_id, userId, userId]
  );
  return rows.filter(row => !rules.platformIdentity(row, options).isReadonly).map(({ id, name }) => ({ id, name }));
}

async function activeWriter(q, id, options) {
  const user = await q.get("SELECT id, role FROM users WHERE id = ? AND status = 'active'", [id]);
  return user && !rules.platformIdentity(user, options).isReadonly ? user : null;
}

async function canHandle(q, task, project, options) {
  if (!task.assignee_user_id) return false;
  if (task.route === 'pm') {
    return task.assignee_user_id === project.pm_user_id && !!await activeWriter(q, project.pm_user_id, options);
  }
  return task.route === 'dev' && (await devAssigneesOf(q, project, options, task.assignee_user_id)).length > 0;
}

async function acceptorOf(q, task, project, options, review) {
  if (review.status !== 'submitted' || !review.latest_submission) return null;
  for (const id of new Set([task.created_by, project.pm_user_id])) {
    if (id === task.assignee_user_id || id === review.latest_submission.operator_id) continue;
    const user = await activeWriter(q, id, options);
    if (!user) continue;
    const access = await rules.loadProjectAccess(q, project.id, user, options);
    if (access.isMember && rules.canViewProject(access)) return id;
  }
  return null;
}

async function demandPartiesOf(q, projectId) {
  return q.all("SELECT id, name FROM sysbuild_parties WHERE project_id = ? AND side = 'demand' ORDER BY sort_order, id", [projectId]);
}

async function holdersOf(q, task, project, options, review) {
  const status = task.handle_status;
  const holders = [];
  let current = null;
  let hint = '';
  let label = LABELS[status];
  if (status === 'confirming') {
    current = await q.get("SELECT * FROM sysbuild_task_confirm_rounds WHERE task_id=? AND project_id=? AND status='pending'", [task.id, project.id]);
    if (!current) throw work.invalidState('没有找到正在等待表态的轮次');
    const arbitration = current.mode === 'arbitration';
    if (arbitration) label = '待需求方拍板';
    current.votes = arbitration ? [] : await q.all(
      'SELECT * FROM sysbuild_task_confirm_votes WHERE round_id=? AND project_id=? ORDER BY party_id',
      [current.id, project.id]
    );
    if (arbitration && !task.demand_party_name) {
      const department = await q.get('SELECT name FROM sysbuild_parties WHERE project_id=? AND id=?',[project.id,task.demand_party_id]);
      task = { ...task, demand_party_name:department?.name };
    }
    const pending = arbitration
      ? [{ party_id: task.demand_party_id, party_name: task.demand_party_name }]
      : current.votes.filter(v => v.status === 'pending');
    for (const party of pending) {
      const owner = await work.responsibleUser(q, project.id, party.party_id);
      party.responsible_user_id = owner?.userId ?? null;
      party.responsible_delegation_id = owner?.delegationId ?? null;
      if (arbitration) Object.assign(current, party);
      if (!owner) hint = '请补任需求部门负责人，或撤回后另行处理';
      holders.push({ user_id: party.responsible_user_id, party_id: party.party_id,
        party_name: party.party_name, delegation_id: party.responsible_delegation_id });
    }
  } else if (status === 'pm_pending' || status === 'pm_review') {
    holders.push({ user_id: project.pm_user_id });
    if (status === 'pm_pending') {
      const last = await q.get(`SELECT json_extract(payload_json,'$.hint') AS hint FROM sysbuild_events
        WHERE project_id=? AND object_type='work_task' AND object_id=?
          AND json_extract(payload_json,'$.to')='pm_pending' ORDER BY id DESC LIMIT 1`, [project.id,task.id]);
      hint = last?.hint || '';
    }
  } else if (status === 'lead_review') {
    const lead = await work.developerResponsible(q, project.id);
    holders.push({ user_id: lead?.userId ?? null });
    if (!lead) hint = '尚无开发方负责人，请由 PM 收回或补任';
  } else if (status === 'in_review') {
    const submission = review || await work.latestReviewState(q, project.id, task);
    const id = await acceptorOf(q, task, project, options, submission);
    if (id) holders.push({ user_id: id });
    if (!id) hint = '无人符合验收条件，可由 PM 直接完成或请平台管理员代验';
    else if (id !== task.created_by) hint = '提出人 ' + task.creator_name + ' 不能验收，改由 PM 验收';
  } else if (['dev_review', 'todo', 'rework'].includes(status)) {
    holders.push({ user_id: task.assignee_user_id });
  }
  for (const holder of holders) {
    const person = holder.user_id && await q.get('SELECT COALESCE(display_name,username) AS name FROM users WHERE id=?', [holder.user_id]);
    holder.name = person?.name || '尚无现任负责人';
  }
  const names = holders.map(h => h.party_name ? h.party_name + '（' + h.name + '）' : h.name);
  const since = current?.created_at || task.status_since;
  const waiting = holders.length || status === 'in_review'
    ? Math.max(0, Math.floor((Date.now() - new Date(since.replace(' ', 'T')).getTime()) / 86400000)) : 0;
  return { holders, current, step: { label, holder_names: names, hint, waiting_days: waiting } };
}

module.exports = { LABELS, devAssigneesOf, canHandle, acceptorOf, holdersOf, demandPartiesOf };

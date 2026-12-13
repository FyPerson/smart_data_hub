'use strict';

const { ENUMS } = require('./schema');
const { readId, readText } = require('./membership-people');
const { invalid, invalidState, readAttachmentIds } = require('./work-core');
const actors = require('./task-actors');
const rounds = require('./task-rounds');
const flow = require('./task-transitions');

const planFields = ['kind', 'scope_impact', 'delay_node_id', 'delay_days'];
const optionsByStage = { dev_review: ['agree','dispute','escalate','return'], lead_review: ['agree','dispute','return'] };

function note(body, field, label, required) {
  const value = body[field];
  if (!required && (value == null || value === '')) return null;
  return readText(value, field, label, 500);
}

function proxyInfo(body, identity, responsibleId) {
  const proxy = responsibleId !== identity.userId;
  return {
    responsible_user_id: responsibleId, by_proxy: proxy, actor_user_id: identity.userId,
    proxy_reason: proxy ? note(body, 'proxy_reason', '代办理由', true) : null,
  };
}

async function selectDeveloper(q, project, options, value) {
  const id = readId(value, 'assignee_user_id', '开发人员');
  if (!(await actors.devAssigneesOf(q, project, options, id)).length) throw invalidState('请选择仍可办理的开发人员');
  return id;
}

function fieldsOf(action, body, task) {
  switch (action) {
    case 'judge':
      if (body.disposition !== 'now') return ['disposition','disposition_text'];
      return ['disposition','disposition_text','planned_on','demand_party_id', ...planFields,
        ...(body.scope_impact === 'decrease' ? [] : ['route']),
        ...(body.route === 'dev' && body.scope_impact !== 'decrease' ? ['assignee_user_id'] : [])];
    case 'assess':
      return ['decision','reason','proxy_reason', ...(body.decision === 'dispute' ? planFields : []),
        ...(task.handle_status === 'lead_review' && body.decision !== 'return' ? ['assignee_user_id'] : [])];
    case 'pm_review':
      return ['decision','reason','demand_party_id', ...(body.decision === 'drop' ? ['drop_to'] : []),
        ...(['adopt','keep'].includes(body.decision) ? ['attachment_ids'] : [])];
    case 'arbitrate':
      return ['decision','text','proxy_reason','expected_delegation_id'];
    default: throw invalid('请选择要预览的操作', 'action');
  }
}

async function prepareJudge(q, env) {
  const { task, body, project, options, preview, identity, planDay } = env;
  if (!ENUMS.taskDisposition.includes(body.disposition)) throw invalid('请选择处理去向','disposition');
  const text = preview ? null : note(body,'disposition_text','原因或答复',['no','answered'].includes(body.disposition));
  const next = { ...task, disposition:body.disposition, disposition_text:text, classified_by:identity.userId };
  if (!preview) next.classified_at = (await q.get("SELECT datetime('now','localtime') AS stamp")).stamp;
  const details = { disposition:body.disposition, disposition_text:text };
  if (body.disposition !== 'now') {
    return { next:{ ...next, result_text:text }, destination:flow.fixed('closed','disposition'),
      event:'task_judged', details:{ ...details, transition:'T02' } };
  }
  const plan = await flow.assertPlan(q, project.id, body);
  Object.assign(next, plan);
  next.demand_party_id = await flow.demandOf(q, next, body, true);
  if (Object.hasOwn(body,'planned_on')) next.planned_on = planDay(body.planned_on);
  if (plan.scope_impact === 'decrease') {
    next.route = null;
    next.assignee_user_id = null;
  } else if (body.route === 'pm') {
    next.route = 'pm';
    next.assignee_user_id = project.pm_user_id;
    if (!await actors.canHandle(q, next, project, options)) {
      throw invalidState('PM 已不能办理，请先更换 PM');
    }
  } else if (body.route === 'dev') {
    next.route = 'dev';
    next.assignee_user_id = await selectDeveloper(q, project, options, body.assignee_user_id);
  } else throw invalid('请选择办理方式','route');
  const transition = next.route === 'dev' ? 'T03' : next.route === 'pm' ? 'T04' : 'T05';
  return { next, destination:next.route === 'dev' ? flow.fixed('dev_review') : null, event:'task_judged',
    details:{ ...details, ...plan, transition, route:next.route, assignee_user_id:next.assignee_user_id,
      planned_on:next.planned_on, demand_party_id:next.demand_party_id } };
}

async function prepareAssessment(q, env) {
  const { task, body, project, options, preview, identity, target, user } = env;
  const lead = task.handle_status === 'lead_review';
  const decision = body.decision;
  if (!optionsByStage[task.handle_status]?.includes(decision)) throw invalidState('当前环节不允许这个评估结论');
  if (decision === 'escalate' && (!target.developerId || task.assignee_user_id === target.developerId)) {
    throw invalidState('开发方没有其他现任负责人可以接手评估');
  }
  const next = { ...task };
  if (lead && decision !== 'return') {
    next.assignee_user_id = await selectDeveloper(q, project, options, body.assignee_user_id ?? task.assignee_user_id);
  }
  const base = flow.planOf(task);
  const plan = decision === 'dispute' ? await flow.assertPlan(q, project.id, body) : null;
  if (plan && planFields.every(field => base[field] === plan[field])) throw invalidState('评估方案与初判完全相同，请选择与初判一致');
  const destination = { agree:null, dispute:flow.fixed('pm_review'), escalate:flow.fixed('lead_review'), return:flow.fixed('pm_pending') }[decision];
  if (preview) return { next, destination };
  const reason = note(body,'reason','评估理由',decision !== 'agree');
  const proxy = proxyInfo(body,identity,target.holderId);
  const stage = lead ? 'lead' : 'dev';
  const transition = (lead
    ? { agree:'T10', dispute:'T11', return:'T12' }
    : { agree:'T06', dispute:'T07', escalate:'T08', return:'T09' })[decision];
  const row = await q.run(
    `INSERT INTO sysbuild_task_assessments(project_id,task_id,stage,evaluator_user_id,actor_user_id,by_proxy,
       decision,base_plan_json,kind,scope_impact,delay_node_id,delay_days,assignee_user_id,reason)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [project.id,task.id,stage,target.holderId,Number(user.id),proxy.by_proxy ? 1 : 0,decision,JSON.stringify(base),
      plan?.kind ?? null,plan?.scope_impact ?? null,plan?.delay_node_id ?? null,plan?.delay_days ?? null,next.assignee_user_id,reason]
  );
  return { next, destination, event:'task_assessed', details:{ transition, stage, decision, reason, ...proxy,
    assessment_id:row.lastID, assignee_user_id:next.assignee_user_id, ...plan } };
}

async function preparePmReview(q, env) {
  const { task, body, project, preview, identity, bind, user } = env;
  const assessment = await q.get('SELECT * FROM sysbuild_task_assessments WHERE project_id=? AND task_id=? ORDER BY id DESC LIMIT 1', [project.id,task.id]);
  if (assessment?.decision !== 'dispute') throw invalidState('找不到本次分歧评估');
  const decision = body.decision;
  if (!['adopt','keep','escalate','drop'].includes(decision)) throw invalid('请选择复核结论','decision');
  const drop = decision === 'drop';
  if (drop && !['no','next'].includes(body.drop_to)) throw invalid('请选择改为下一期或不做','drop_to');
  const next = flow.withPlan(task, decision === 'adopt' ? assessment : task);
  next.demand_party_id = await flow.demandOf(q,task,body,!drop && !task.demand_party_id);
  if (decision === 'escalate' && !next.demand_party_id) throw invalidState('本项目还没有需求方，请先到成员与授权添加');
  const destination = drop ? flow.fixed('closed','disposition')
    : decision === 'escalate' ? flow.fixed('confirming',null,'arbitration') : null;
  if (preview) return { next, destination };
  const reason = note(body,'reason','复核理由',decision !== 'adopt');
  const review = await q.run(
    `INSERT INTO sysbuild_task_pm_reviews(project_id,task_id,assessment_id,decision,drop_to,reason,created_by)
      VALUES (?,?,?,?,?,?,?)`, [project.id,task.id,assessment.id,decision,body.drop_to ?? null,reason,identity.userId]
  );
  const ids = readAttachmentIds(body.attachment_ids);
  if (ids.length) {
    await env.verifyScreenshot(q, ids, '请上传复核凭据截图');
    await bind(q,user,project.id,'task_pm_review',review.lastID,ids);
  }
  if (drop) Object.assign(next,{ disposition:body.drop_to, disposition_text:reason, result_text:reason });
  if (decision === 'escalate') {
    await rounds.open(q,user,next,{ ...destination, pm_plan_json:JSON.stringify(flow.planOf(task)),
      dev_plan_json:JSON.stringify(flow.planOf(assessment)), assessment_id:assessment.id, pm_review_id:review.lastID });
  }
  const transition = { adopt:'T13', keep:'T14', escalate:'T15', drop:'T16' }[decision];
  return { next, destination, event:'task_pm_reviewed', details:{ transition, decision, reason,
    assessment_id:assessment.id, pm_review_id:review.lastID, drop_to:body.drop_to, attachment_ids:ids } };
}

function prepareArbitration(task, round, decision) {
  if (['next','no'].includes(decision)) {
    return { next:task, destination:flow.fixed('closed','vetoed') };
  }
  if (!['pm','dev'].includes(decision)) throw invalid('请选择拍板结论','decision');
  const plan = JSON.parse(decision === 'pm' ? round.pm_plan_json : round.dev_plan_json);
  return { next:flow.withPlan(task, plan), destination:null };
}

async function prepareDecision(q, action, env) {
  switch (action) {
    case 'judge': return prepareJudge(q,env);
    case 'assess': return prepareAssessment(q,env);
    case 'pm_review': return preparePmReview(q,env);
    case 'arbitrate': return prepareArbitration(env.task,env.current,env.body.decision);
    default: throw invalid('请选择操作','action');
  }
}

module.exports = { fieldsOf, prepareDecision, prepareArbitration, proxyInfo, note, selectDeveloper };

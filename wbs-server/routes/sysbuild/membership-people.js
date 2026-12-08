'use strict';

const rules = require('./rules');
const { makeError } = require('./db');
const { writeEvent } = require('./events');

const NAME_MAX = 50;
const REASON_MAX = 500;
const DEVELOPER_MAX = 30;
const ASSIGNMENT_SOURCE = 'direct_assignment';
const hasKey = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const stateError = (message, field) => Object.assign(makeError(409, 'SYSBUILD_STATE', message), field ? { field } : {});
const invalid = (message, field) => Object.assign(makeError(400, 'SYSBUILD_INVALID_INPUT', message), { field });

function readText(value, field, label, limit) {
  if (value === undefined || value === null) throw invalid(`${label}必填`, field);
  if (typeof value !== 'string') throw invalid(`${label}必须是文本`, field);
  const text = value.trim();
  if (!text) throw invalid(`${label}必填`, field);
  if (rules.hasControlChar(text)) throw invalid(`${label}不能包含控制字符`, field);
  if (Array.from(text).length > limit) throw invalid(`${label}不能超过 ${limit} 个字符`, field);
  return text;
}

function readId(value, field, label, optional = false) {
  if (value === undefined || value === null) {
    if (optional) return null;
    throw invalid(`${label}必填`, field);
  }
  const id = rules.parseId(value);
  if (id === null) throw invalid(`${label}编号不合法`, field);
  return id;
}

function readUserIdList(value, field, label) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw invalid(`${label}必须是账号列表`, field);
  if (value.length > DEVELOPER_MAX) throw invalid(`${label}最多指定 ${DEVELOPER_MAX} 人`, field);
  const ids = [];
  const seen = new Set();
  for (const item of value) {
    const id = readId(item, field, label);
    if (seen.has(id)) throw invalid(`${label}不能重复`, field);
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function assertFields(value, fields, prefix) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw invalid('人员指定参数必须是 JSON 对象', prefix || 'body');
  }
  for (const key of Object.keys(value)) {
    if (!fields.includes(key)) throw invalid('不支持的人员指定字段', prefix ? `${prefix}.${key}` : key);
  }
}

function readPair(value, side, prefix = '') {
  const leaderField = prefix + 'leader_user_id';
  const representativeField = prefix + 'representative_user_id';
  const leaderId = readId(value.leader_user_id, leaderField, '领导账号');
  const representativeId = readId(value.representative_user_id, representativeField, '负责人账号', side === 'dev' || side === 'any');
  // FB-1 B26（300 H2）：开发方只设一名负责人——旧字段（leader_user_id / representative_user_id）载荷里两个不同账号 → 400（不能再建 / 改成两人配置）；
  //   两个字段给同一账号、或只填领导 = 单一负责人（按 responsible_user_id 同一条路径落，FB-1b）。
  //   换人接口（readRoleChange）读请求时还不知道是哪类参与方，用 side = 'any' 原样返回，由 replacePeople 按参与方类别判定（开发方同上，需求方仍要求两个不同账号）。
  if (side === 'any') return { leaderId, representativeId, leaderField, representativeField, single: false };
  if (side === 'dev') {
    if (representativeId !== null && representativeId !== leaderId) throw invalid('开发方只设一名负责人，领导账号与负责人账号须为同一人', representativeField);
    // FB-1b：旧载荷只填领导、负责人留空 = 单一负责人（该人即生效负责人，与两字段同一账号同一条路径），不再建「只有领导、没有授权」的开发方（Q6）。
    return { leaderId, representativeId: leaderId, leaderField, representativeField, single: true };
  }
  if (leaderId === representativeId) throw invalid('领导与负责人须由不同账号担任', representativeField);
  return { leaderId, representativeId, leaderField, representativeField, single: false };
}

function readParty(value, side, prefix = '') {
  if (side === 'dev' && value && typeof value === 'object' && !Array.isArray(value) && hasKey(value, 'responsible_user_id')) {
    const allowed = prefix ? ['name', 'responsible_user_id', 'developer_user_ids'] : ['side', 'name', 'responsible_user_id', 'developer_user_ids'];
    assertFields(value, allowed, prefix.slice(0, -1));
    const name = readText(value.name, prefix + 'name', '参与方名称', NAME_MAX);
    const responsibleField = prefix + 'responsible_user_id';
    const developerField = prefix + 'developer_user_ids';
    const responsibleId = readId(value.responsible_user_id, responsibleField, '开发方负责人账号');
    const developerIds = readUserIdList(value.developer_user_ids, developerField, '开发人员账号');
    if (developerIds.includes(responsibleId)) throw invalid('开发人员不能与开发方负责人重复', developerField);
    return {
      side, name, leaderId: responsibleId, representativeId: responsibleId,
      leaderField: responsibleField, representativeField: responsibleField,
      developerIds, developerField, singleResponsible: true,
    };
  }
  const baseFields = side === 'dev'
    ? ['name', 'leader_user_id', 'representative_user_id', 'developer_user_ids']
    : ['name', 'leader_user_id', 'representative_user_id'];
  assertFields(value, prefix ? baseFields : ['side', ...baseFields], prefix.slice(0, -1));
  const name = readText(value.name, prefix + 'name', '参与方名称', NAME_MAX);
  const pair = readPair(value, side, prefix);
  const developerField = prefix + 'developer_user_ids';
  const developerIds = side === 'dev' ? readUserIdList(value.developer_user_ids, developerField, '开发人员账号') : [];
  if (developerIds.includes(pair.leaderId) || (pair.representativeId !== null && developerIds.includes(pair.representativeId))) {
    throw invalid('开发人员不能与领导或负责人重复', developerField);
  }
  return { side, name, ...pair, developerIds, developerField, singleResponsible: pair.single === true };
}

function readInitialParties(body) {
  if (!Array.isArray(body.demand_parties) || body.demand_parties.length === 0) {
    throw invalid('至少指定一个需求部门及其领导、负责人', 'demand_parties');
  }
  const parties = body.demand_parties.map((value, index) => readParty(value, 'demand', `demand_parties[${index}].`));
  if (body.dev_party !== undefined && body.dev_party !== null) parties.push(readParty(body.dev_party, 'dev', 'dev_party.'));
  return parties;
}

function readRoleChange(body) {
  if (body && typeof body === 'object' && !Array.isArray(body) && hasKey(body, 'responsible_user_id')) {
    assertFields(body, ['responsible_user_id', 'expected_appointment_id', 'expected_delegation_id', 'reason']);
    for (const field of ['expected_appointment_id', 'expected_delegation_id']) {
      if (!hasKey(body, field)) throw invalid('必须提供当前身份或明确留空', field);
    }
    const responsibleId = readId(body.responsible_user_id, 'responsible_user_id', '开发方负责人账号');
    return {
      singleResponsible: true,
      leaderId: responsibleId,
      representativeId: responsibleId,
      leaderField: 'responsible_user_id',
      representativeField: 'responsible_user_id',
      expectedAppointmentId: readId(body.expected_appointment_id, 'expected_appointment_id', '任职', true),
      expectedDelegationId: readId(body.expected_delegation_id, 'expected_delegation_id', '授权', true),
      reason: readText(body.reason, 'reason', '更换原因', REASON_MAX),
    };
  }
  assertFields(body, ['leader_user_id', 'representative_user_id', 'expected_appointment_id', 'expected_delegation_id', 'reason']);
  // FB-1d M1（305）：旧载荷只填领导（representative_user_id 缺省或留空）时不在这里 400——代表字段是否必填由 replacePeople 按参与方类别判定
  //   （开发方：缺省 / 留空 = 领导本人单一负责人；需求方：缺省 / 留空仍 400「请选择负责人」）。两个 expected 字段仍必须显式提供（可明确留空）。
  for (const field of ['expected_appointment_id', 'expected_delegation_id']) { // 旧载荷的两个并发校验字段必须显式提供
    if (!hasKey(body, field)) throw invalid('必须提供当前身份或明确留空', field);
  }
  const pair = readPair(body, 'any');
  return {
    ...pair,
    singleResponsible: false,
    expectedAppointmentId: readId(body.expected_appointment_id, 'expected_appointment_id', '任职', true),
    expectedDelegationId: readId(body.expected_delegation_id, 'expected_delegation_id', '授权', true),
    reason: readText(body.reason, 'reason', '更换原因', REASON_MAX),
  };
}

function emit(q, operator, projectId, objectType, objectId, eventType, payload) {
  return writeEvent(q, {
    projectId, objectType, objectId, eventType, payload, operatorId: Number(operator.id),
    operatorName: operator.display_name || operator.username || ('user#' + operator.id),
  });
}

async function eligibleMember(q, project, operator, userId, field, partyId, reuse) {
  const user = await q.get('SELECT id, status FROM users WHERE id = ?', [userId]);
  if (!user || user.status !== 'active') throw invalid('账号不存在或不可用', field);
  if (userId === Number(operator.id) || userId === Number(project.pm_user_id)) throw stateError('不能把项目经理或操作人指定为普通成员、领导或负责人', field);
  const member = await q.get(
    'SELECT id, user_id, party_id, joined_at FROM sysbuild_members WHERE project_id = ? AND user_id = ? AND removed_at IS NULL LIMIT 1',
    [project.id, userId]
  );
  if (!member) return null;
  if (member.party_id !== partyId) throw stateError('该账号已有其他项目内归属，请先移出后再添加', field);
  if (!reuse || member.joined_at === null) throw stateError('该账号已有本项目成员记录', field);
  return member;
}

async function addMemberRow(q, operator, projectId, partyId, userId) {
  const ins = await q.run(
    "INSERT INTO sysbuild_members (project_id, party_id, user_id, joined_at, added_by) VALUES (?, ?, ?, datetime('now','localtime'), ?)",
    [projectId, partyId, userId, Number(operator.id)]
  );
  await emit(q, operator, projectId, 'member', ins.lastID, 'member_added', { user_id: userId, party_id: partyId, source: ASSIGNMENT_SOURCE });
  return q.get('SELECT id, party_id, user_id, joined_at FROM sysbuild_members WHERE id = ?', [ins.lastID]);
}

async function addMember(q, project, operator, partyId, userId) {
  await eligibleMember(q, project, operator, userId, 'user_id', partyId, false);
  return addMemberRow(q, operator, project.id, partyId, userId);
}

async function pairMembers(q, project, operator, partyId, pair, reuse) {
  const leader = await eligibleMember(q, project, operator, pair.leaderId, pair.leaderField, partyId, reuse);
  if (pair.singleResponsible) return { leader, representative: leader };
  return {
    leader,
    representative: pair.representativeId === null ? null : await eligibleMember(q, project, operator, pair.representativeId, pair.representativeField, partyId, reuse),
  };
}

async function revokeDelegation(q, operator, projectId, delegation, reason) {
  const result = await q.run("UPDATE sysbuild_delegations SET status = 'revoked', revoked_at = datetime('now','localtime'), revoke_reason = ? WHERE id = ? AND status = 'active'", [reason, delegation.id]);
  if (!result.changes) throw stateError('授权状态已变化，请刷新后重试');
  await emit(q, operator, projectId, 'delegation', delegation.id, 'delegation_revoked', { party_id: delegation.party_id, member_id: delegation.member_id, reason });
}

async function endAppointment(q, operator, projectId, appointment, reason, revokeReason = reason) {
  const result = await q.run("UPDATE sysbuild_appointments SET status = 'ended', ended_at = datetime('now','localtime'), end_reason = ? WHERE id = ? AND status = 'active'", [reason, appointment.id]);
  if (!result.changes) throw stateError('任职状态已变化，请刷新后重试');
  await emit(q, operator, projectId, 'appointment', appointment.id, 'appointment_ended', { party_id: appointment.party_id, member_id: appointment.member_id, end_reason: reason });
  const delegations = await q.all("SELECT id, party_id, member_id FROM sysbuild_delegations WHERE appointment_id = ? AND party_id = ? AND status = 'active' ORDER BY id", [appointment.id, appointment.party_id]);
  for (const delegation of delegations) await revokeDelegation(q, operator, projectId, delegation, revokeReason);
}

async function assignLeader(q, operator, projectId, partyId, memberId, before, reason) {
  const result = await q.run(
    "INSERT INTO sysbuild_appointments (party_id, member_id, status, proposed_by, effective_at) VALUES (?, ?, 'active', ?, datetime('now','localtime'))",
    [partyId, memberId, Number(operator.id)]
  );
  await emit(q, operator, projectId, 'appointment', result.lastID, 'appointment_activated', {
    party_id: partyId, member_id: memberId, source: ASSIGNMENT_SOURCE, replaced: before ? [before.id] : [], reason,
  });
  return result.lastID;
}

async function assignRepresentative(q, operator, projectId, partyId, memberId, appointmentId, before, reason) {
  const result = await q.run(
    "INSERT INTO sysbuild_delegations (party_id, member_id, appointment_id, status, proposed_by, effective_at) VALUES (?, ?, ?, 'active', ?, datetime('now','localtime'))",
    [partyId, memberId, appointmentId, Number(operator.id)]
  );
  await emit(q, operator, projectId, 'delegation', result.lastID, 'delegation_activated', {
    party_id: partyId, member_id: memberId, appointment_id: appointmentId, source: ASSIGNMENT_SOURCE, replaced: before ? [before.id] : [], reason,
  });
  return result.lastID;
}

async function addParty(q, project, operator, values) {
  await pairMembers(q, project, operator, null, values, false);
  for (const devUid of (values.developerIds || [])) {
    await eligibleMember(q, project, operator, devUid, values.developerField || 'developer_user_ids', null, false);
  }
  const order = await q.get('SELECT COALESCE(MAX(sort_order), 0) AS top FROM sysbuild_parties WHERE project_id = ?', [project.id]);
  const sortOrder = order.top + 1;
  const ins = await q.run('INSERT INTO sysbuild_parties (project_id, side, name, sort_order, created_by) VALUES (?, ?, ?, ?, ?)',
    [project.id, values.side, values.name, sortOrder, Number(operator.id)]);
  const partyId = ins.lastID;
  await emit(q, operator, project.id, 'party', partyId, 'party_created', { side: values.side, name: values.name, source: ASSIGNMENT_SOURCE });
  const leader = await addMemberRow(q, operator, project.id, partyId, values.leaderId);
  const appointmentId = await assignLeader(q, operator, project.id, partyId, leader.id, null, null);
  if (values.singleResponsible) {
    await assignRepresentative(q, operator, project.id, partyId, leader.id, appointmentId, null, null);
  } else {
    const representative = values.representativeId === null ? null : await addMemberRow(q, operator, project.id, partyId, values.representativeId);
    if (representative) await assignRepresentative(q, operator, project.id, partyId, representative.id, appointmentId, null, null);
  }
  for (const devUid of (values.developerIds || [])) {
    await addMemberRow(q, operator, project.id, partyId, devUid);
  }
  return { id: partyId, side: values.side, name: values.name, sort_order: sortOrder };
}

async function addInitialParties(q, project, operator, parties) {
  const seen = new Set();
  for (const party of parties) {
    const pairs = [[party.leaderId, party.leaderField]];
    if (!party.singleResponsible) pairs.push([party.representativeId, party.representativeField]);
    for (const devUid of (party.developerIds || [])) pairs.push([devUid, party.developerField || 'developer_user_ids']);
    for (const [id, field] of pairs) {
      if (id === null) continue;
      if (seen.has(id)) throw invalid('同一项目的指定账号不能重复', field);
      seen.add(id);
    }
  }
  for (const party of parties) await addParty(q, project, operator, party);
}

async function currentRoles(q, partyId) {
  const appointment = await q.get(
    "SELECT a.id, a.party_id, a.member_id, m.user_id FROM sysbuild_appointments a JOIN sysbuild_members m ON m.id = a.member_id WHERE a.party_id = ? AND a.status = 'active'",
    [partyId]
  );
  const delegation = await q.get(
    "SELECT d.id, d.party_id, d.member_id, d.appointment_id, m.user_id FROM sysbuild_delegations d JOIN sysbuild_members m ON m.id = d.member_id WHERE d.party_id = ? AND d.status = 'active'",
    [partyId]
  );
  return { appointment, delegation };
}

async function replacePeople(q, project, operator, party, rawValues) {
  let values = rawValues;
  // B26（300 H2）：旧字段载荷在这里按参与方类别收口——开发方：两个不同账号 → 400；同一账号或负责人留空 = 单一负责人（走下面 singleResponsible 同一条路径，FB-1b）。
  //   需求方仍要求领导与负责人是两个不同账号（原先在读请求处判，现在读请求时不知类别，统一在这里判）。
  if (!values.singleResponsible && values.leaderId !== undefined) {
    if (party.side === 'dev') {
      if (values.representativeId !== null && values.representativeId !== values.leaderId) throw invalid('开发方只设一名负责人，领导账号与负责人账号须为同一人', values.representativeField);
      // FB-1b：负责人留空（只填领导）与同一账号同路径——领导即单一负责人。
      if (values.representativeId === null || values.representativeId === values.leaderId) values = { ...values, representativeId: values.leaderId, singleResponsible: true };
    } else if (values.representativeId === values.leaderId) {
      throw invalid('领导与负责人须由不同账号担任', values.representativeField);
    }
  }
  const { appointment, delegation } = await currentRoles(q, party.id);
  if ((appointment?.id ?? null) !== values.expectedAppointmentId || (delegation?.id ?? null) !== values.expectedDelegationId) {
    throw stateError('参与方的任职或授权已变化，请刷新后重试');
  }
  if (values.singleResponsible) {
    if (party.side !== 'dev') throw invalid('只有开发方支持单一负责人指定', 'responsible_user_id');
    const existing = await pairMembers(q, project, operator, party.id, values, true);
    if (appointment && delegation && appointment.user_id === values.leaderId && delegation.user_id === values.leaderId && delegation.appointment_id === appointment.id) {
      return { changed: false, appointment_id: appointment.id, delegation_id: delegation.id };
    }
    // B28（300 M3）：两人配置收敛为一人，现任任职就是目标本人时保留任职编号（按任职编号绑定的待确认任务不失去依据），只重建需要变更的授权。
    if (appointment && appointment.user_id === values.leaderId) {
      if (delegation) await revokeDelegation(q, operator, project.id, delegation, values.reason);
      const keptDelegationId = await assignRepresentative(q, operator, project.id, party.id, appointment.member_id, appointment.id, delegation, values.reason);
      return { changed: true, appointment_id: appointment.id, delegation_id: keptDelegationId };
    }
    if (appointment) await endAppointment(q, operator, project.id, appointment, values.reason);
    if (delegation && delegation.appointment_id !== appointment?.id) {
      await revokeDelegation(q, operator, project.id, delegation, values.reason);
    }
    const member = existing.leader || await addMemberRow(q, operator, project.id, party.id, values.leaderId);
    const appointmentId = await assignLeader(q, operator, project.id, party.id, member.id, appointment, values.reason);
    const delegationId = await assignRepresentative(q, operator, project.id, party.id, member.id, appointmentId, delegation, values.reason);
    return { changed: true, appointment_id: appointmentId, delegation_id: delegationId };
  }
  if (delegation && delegation.appointment_id !== appointment?.id) throw stateError('本方生效授权的任职依据已失效，请先撤销授权');
  if (values.representativeId === null && (party.side === 'demand' || delegation)) {
    throw invalid('请选择负责人，开发方已有负责人的可另行撤销授权', values.representativeField);
  }
  const existing = await pairMembers(q, project, operator, party.id, values, true);
  const leaderChanged = appointment?.user_id !== values.leaderId;
  const representativeChanged = (delegation?.user_id ?? null) !== values.representativeId;
  if (!leaderChanged && !representativeChanged) {
    return { changed: false, appointment_id: appointment.id, delegation_id: delegation?.id ?? null };
  }
  if (leaderChanged && appointment) await endAppointment(q, operator, project.id, appointment, values.reason);
  if (delegation && !leaderChanged && representativeChanged) {
    await revokeDelegation(q, operator, project.id, delegation, values.reason);
  }
  let appointmentId = appointment?.id;
  if (leaderChanged) {
    const member = existing.leader || await addMemberRow(q, operator, project.id, party.id, values.leaderId);
    appointmentId = await assignLeader(q, operator, project.id, party.id, member.id, appointment, values.reason);
  }
  let delegationId = delegation?.id ?? null;
  if ((leaderChanged || representativeChanged) && values.representativeId !== null) {
    const member = existing.representative || await addMemberRow(q, operator, project.id, party.id, values.representativeId);
    delegationId = await assignRepresentative(q, operator, project.id, party.id, member.id, appointmentId, delegation, values.reason);
  }
  return { changed: true, appointment_id: appointmentId, delegation_id: delegationId };
}

async function cascadeMemberRemoval(q, operator, projectId, memberId) {
  const appointments = await q.all("SELECT id, party_id, member_id FROM sysbuild_appointments WHERE member_id = ? AND status = 'active' ORDER BY id", [memberId]);
  for (const item of appointments) await endAppointment(q, operator, projectId, item, '成员移出', '领导已移出，需重新指定负责人');
  const delegations = await q.all("SELECT id, party_id, member_id FROM sysbuild_delegations WHERE member_id = ? AND status = 'active' ORDER BY id", [memberId]);
  for (const item of delegations) await revokeDelegation(q, operator, projectId, item, '成员移出');
}

module.exports = {
  NAME_MAX, REASON_MAX, ASSIGNMENT_SOURCE, invalid, stateError, emit, readId, readText, readParty,
  readInitialParties, readRoleChange, addInitialParties, addParty, addMember, replacePeople,
  endAppointment, revokeDelegation, cascadeMemberRemoval,
};

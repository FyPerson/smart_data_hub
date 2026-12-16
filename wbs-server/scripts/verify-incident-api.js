/**
 * 故障记录模块后端接口测试（T1）
 * 方案 docs/local/故障记录/故障记录_方案_20261210_v3.0.md
 *
 * 覆盖：事发完整流 / 事后流（含退回重填）/ 复发退回 / 代为归档（两种来源 + 去标记）/ 重新打开 / 转交（转出人只读）与改派 / 作废 /
 *       原因类别「具体对象」必填 / 「其他」受影响系统说明必填 / 时间校验 / 权限（含按用户表当前角色判定）/
 *       平台管理员代办留痕 / 状态已变化 409 / 附件（上传 → 鉴权下载 → 移除后 404 → 失败不留文件 → 直链被拒）/
 *       通知（钉钉替身写 sent、已归档 409、收件人未启用 400）/ 列表筛选 / 就绪接口。
 *
 * 用法：node scripts/verify-incident-api.js
 * 经 scripts/lib/test-env.js 自起临时隔离实例（钉钉走替身），不碰 3000 与业务库；测试造的用户、记录、附件文件、钉钉配置跑完清理。
 */
'use strict';
const path = require('path');
const fs = require('fs');
const fx = require('./_test-fixture');
const testEnv = require('./lib/test-env');
const { LOG_FILE: STUB_LOG_FILE } = require('../utils/dingtalk-stub');

const SUPER_ID = 1; // 平台管理员 = 账号编号 1
const TAG = '[INCV]';
let SUFFIX = ''; // 入口里赋值：本次运行的唯一后缀（账号名、标题用）

let BASE = null;
let DB_FILE = null;
let DATA_DIR = null;
let INC_DIR = null; // <数据根>/uploads/incident
const U = {}; // 测试账号 { a1, a2, d1, d2, d3, p1, v1, x1, u1 } -> id
const T = {}; // 令牌

let pass = 0;
let fail = 0;
const results = [];
function check(name, cond, detail) {
  if (cond) { pass += 1; results.push(`  ✅ ${name}`); } else { fail += 1; results.push(`  ❌ ${name}${detail !== undefined ? ' · ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`); }
}

async function api(method, urlPath, token, body) {
  const opts = { method, headers: {} };
  if (token) opts.headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const r = await fetch(`${BASE}${urlPath}`, opts);
  let j = null;
  try { j = await r.json(); } catch (_) { /* 非 json */ }
  return { status: r.status, body: j };
}
// multipart：fields 里的数组按 JSON 文本发；files = [{ name, content }]
async function mp(urlPath, token, fields, files) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields || {})) form.append(k, Array.isArray(v) ? JSON.stringify(v) : String(v));
  for (const f of files || []) form.append('files', new Blob([f.content]), f.name);
  const opts = { method: 'POST', headers: {}, body: form };
  if (token) opts.headers.Authorization = `Bearer ${token}`;
  const r = await fetch(`${BASE}${urlPath}`, opts);
  let j = null;
  try { j = await r.json(); } catch (_) { /* ignore */ }
  return { status: r.status, body: j };
}
async function download(attId, token) {
  const opts = { headers: {} };
  if (token) opts.headers.Authorization = `Bearer ${token}`;
  const r = await fetch(`${BASE}/api/incidents/attachments/${attId}/download`, opts);
  const buf = Buffer.from(await r.arrayBuffer());
  return { status: r.status, text: buf.toString('utf8') };
}

async function dbOpen() {
  const db = await fx.openInstanceDb(DB_FILE);
  await new Promise((resolve) => db.run('PRAGMA busy_timeout = 5000', () => resolve()));
  return db;
}
async function dbRun(sql, params) {
  const db = await dbOpen();
  return new Promise((resolve, reject) => {
    db.run(sql, params || [], function onRun(err) {
      const out = { lastID: this && this.lastID, changes: this && this.changes };
      db.close(() => (err ? reject(err) : resolve(out)));
    });
  });
}
async function dbAll(sql, params) {
  const db = await dbOpen();
  return new Promise((resolve, reject) => {
    db.all(sql, params || [], (err, rows) => { db.close(() => (err ? reject(err) : resolve(rows))); });
  });
}

// ── 时间助手 ─────────────────────────────────────────────────────────────────
const pad = (n) => String(n).padStart(2, '0');
const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const ago = (min) => fmt(new Date(Date.now() - min * 60000));
const ahead = (min) => fmt(new Date(Date.now() + min * 60000));

// ── 记录助手 ─────────────────────────────────────────────────────────────────
let seq = 0;
function liveBody(handlerId, extra) {
  seq += 1;
  return Object.assign({
    register_mode: 'live', title: `${TAG}${SUFFIX}-${seq}`, phenomenon: '系统无法打开，页面白屏',
    occurred_at: ago(90), affected_systems: ['BMS'], handler_id: handlerId,
  }, extra || {});
}
async function register(token, body) { return api('POST', '/api/incidents', token, body); }
async function newLive(handlerId, extra, token) {
  const r = await register(token || T.a1, liveBody(handlerId, extra));
  if (r.status !== 200) throw new Error(`造记录失败 ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.incident.id;
}
const act = (token, id, code, body) => api('POST', `/api/incidents/${id}/actions/${code}`, token, body || {});
const detail = async (token, id) => (await api('GET', `/api/incidents/${id}`, token)).body;
const FILL = { cause_category: 'program_defect', cause_note: '某接口缺少空值判断', cause_handling: '修复并发布补丁' };
const codeOf = (r) => r.body && r.body.code;

// 事发流推进到待填原因
async function toAwaitCause(handlerId) {
  const id = await newLive(handlerId);
  const r = await act(T.a1, id, 'resolve', { recovered_at: ago(10) });
  if (r.status !== 200) throw new Error('resolve 失败 ' + JSON.stringify(r.body));
  return id;
}

async function createUsers() {
  const mk = async (key, role, status) => {
    const r = await dbRun('INSERT INTO users (username, password, display_name, role, status) VALUES (?,?,?,?,?)', [`incv_${key}_${SUFFIX}`, 'x', `${TAG}${key}`, role, status || 'active']);
    U[key] = r.lastID;
    T[key] = await testEnv.signToken(r.lastID);
  };
  await mk('a1', 'admin'); await mk('a2', 'admin');
  await mk('d1', 'user'); await mk('d2', 'user'); await mk('d3', 'user');
  await mk('p1', 'publisher'); await mk('v1', 'viewer'); await mk('x1', 'user', 'disabled'); await mk('u1', 'user');
  T.sa = await testEnv.signToken(SUPER_ID);
}

// ── 清理 ─────────────────────────────────────────────────────────────────────
const savedConfig = [];
let configSaved = false;
async function cleanup() {
  const errs = [];
  try {
    const incs = await dbAll("SELECT id FROM incidents WHERE title LIKE ?", [`${TAG}%`]);
    for (const i of incs) {
      const atts = await dbAll('SELECT file_name FROM incident_attachments WHERE incident_id = ?', [i.id]);
      for (const a of atts) {
        const p = path.resolve(DATA_DIR, 'uploads', a.file_name);
        if (!p.startsWith(path.resolve(INC_DIR) + path.sep)) { errs.push(`附件路径越界已跳过: ${p}`); continue; }
        try { fs.unlinkSync(p); } catch (e) { if (!e || e.code !== 'ENOENT') errs.push(`删附件失败 ${p}: ${e && e.message}`); }
      }
      for (const t of ['incident_attachments', 'incident_events', 'incident_notifications']) await dbRun(`DELETE FROM ${t} WHERE incident_id = ?`, [i.id]);
      await dbRun('DELETE FROM incidents WHERE id = ?', [i.id]);
    }
    await dbRun('DELETE FROM users WHERE username LIKE ?', [`incv_%_${SUFFIX}`]);
    // 钉钉配置还原：先删四个键，再把测试前的行原样放回
    if (configSaved) {
      await dbRun("DELETE FROM system_configs WHERE config_key IN ('dingtalk_app_key','dingtalk_app_secret','dingtalk_robot_code','platform_base_url')");
      for (const row of savedConfig) {
        await dbRun('INSERT INTO system_configs (config_key, config_value_encrypted, updated_by, updated_by_name, updated_at) VALUES (?,?,?,?,?)', [row.config_key, row.config_value_encrypted, row.updated_by, row.updated_by_name, row.updated_at]);
      }
    }
  } catch (e) { errs.push('清理异常: ' + (e && e.message)); }
  return errs;
}

(async () => {
  await fx.ready();
  SUFFIX = String(Date.now()).slice(-7);
  try {
    BASE = fx.BASE;
    DB_FILE = fx.DB_PATH;
    DATA_DIR = testEnv.env().dataDir;
    if (!DATA_DIR) throw new Error('取不到实例数据根（dataDir 为 null）');
    INC_DIR = path.join(DATA_DIR, 'uploads', 'incident');

    // ===== 0 就绪、静态 =====
    const hr = await (await fetch(`${BASE}/api/health/ready`)).json();
    check('就绪接口：modules.incident 就绪', !!(hr.modules && hr.modules.incident && hr.modules.incident.ready === true && hr.modules.incident.code === null), hr.modules && hr.modules.incident);
    check('未登录访问列表 → 401', (await api('GET', '/api/incidents')).status === 401);
    check('受限目录已建：uploads/incident 存在', fs.existsSync(INC_DIR));
    {
      const dir = path.join(__dirname, '..', 'routes', 'incident');
      const hits = fs.readdirSync(dir).filter((f) => /SYSBUILD_/.test(fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n')));
      check('连接层错误码前缀只出现在 index.js 的映射里', hits.length === 1 && hits[0] === 'index.js', hits);
    }
    const sa0 = await dbAll('SELECT role, status FROM users WHERE id = ?', [SUPER_ID]);
    if (!(sa0[0] && sa0[0].role === 'admin' && sa0[0].status === 'active')) throw new Error('实例库里账号 1 不是启用的管理员，无法验证平台管理员用例');
    await createUsers();
    // 保存钉钉配置原行，测试后还原
    const cfg0 = await dbAll("SELECT config_key, config_value_encrypted, updated_by, updated_by_name, updated_at FROM system_configs WHERE config_key IN ('dingtalk_app_key','dingtalk_app_secret','dingtalk_robot_code','platform_base_url')");
    savedConfig.push(...cfg0);
    configSaved = true;

    // ===== 1 选项与候选 =====
    const meta = await api('GET', '/api/incidents/meta', T.a1);
    check('meta：管理员可登记、非平台管理员；选项齐全',
      meta.status === 200 && meta.body.can_register === true && meta.body.is_super_admin === false
      && meta.body.affected_systems.length === 7 && meta.body.cause_categories.length === 9
      && meta.body.cause_categories.filter((c) => c.needs_object).map((c) => c.label).join() === '服务器或硬件故障,资源不足,网络故障,其他'
      && meta.body.upload.max_files === 5 && meta.body.upload.max_bytes === 20 * 1024 * 1024 && meta.body.upload.exts.includes('.zip'), meta.body);
    check('meta：非管理员不能登记；平台管理员标记', (await api('GET', '/api/incidents/meta', T.u1)).body.can_register === false && (await api('GET', '/api/incidents/meta', T.sa)).body.is_super_admin === true);
    const cand = (await api('GET', '/api/incidents/handler-candidates', T.a1)).body.items.map((x) => x.id);
    check('候选：含启用的管理员 / 发布者 / 开发者；不含查看者、停用账号、登记人自己',
      [U.a2, U.d1, U.p1, U.u1].every((id) => cand.includes(id)) && ![U.v1, U.x1, U.a1].some((id) => cand.includes(id)), cand);
    const idPre = await newLive(U.d1);
    const cand2 = (await api('GET', `/api/incidents/handler-candidates?incident=${idPre}`, T.a1)).body.items.map((x) => x.id);
    check('候选（带 incident）：排除建单人与当前跟进人', !cand2.includes(U.a1) && !cand2.includes(U.d1) && cand2.includes(U.d2), cand2);

    // ===== 2 登记校验与权限 =====
    check('非管理员登记 → 403', (await register(T.u1, liveBody(U.d1))).status === 403);
    check('查看者登记 → 403', (await register(T.v1, liveBody(U.d1))).status === 403);
    check('跟进人是查看者 → 400', (await register(T.a1, liveBody(U.v1))).status === 400);
    check('跟进人是停用账号 → 400', (await register(T.a1, liveBody(U.x1))).status === 400);
    check('跟进人是建单人本人 → 400', (await register(T.a1, liveBody(U.a1))).status === 400);
    check('缺跟进人 → 400', (await register(T.a1, liveBody(undefined))).status === 400);
    check('缺标题 → 400', (await register(T.a1, liveBody(U.d1, { title: '' }))).status === 400);
    check('缺现象 → 400', (await register(T.a1, liveBody(U.d1, { phenomenon: '' }))).status === 400);
    check('登记方式不合法 → 400', (await register(T.a1, liveBody(U.d1, { register_mode: 'x' }))).status === 400);
    check('受影响系统为空 → 400', (await register(T.a1, liveBody(U.d1, { affected_systems: [] }))).status === 400);
    check('受影响系统不在选项内 → 400', (await register(T.a1, liveBody(U.d1, { affected_systems: ['乱写'] }))).status === 400);
    check('受影响系统选「其他」不写说明 → 400', (await register(T.a1, liveBody(U.d1, { affected_systems: ['BMS', '其他'] }))).status === 400);
    {
      const r = await register(T.a1, liveBody(U.d1, { affected_systems: ['BMS', '其他'], affected_other_note: '内部小工具' }));
      check('受影响系统选「其他」并写说明 → 200 且说明入库', r.status === 200 && r.body.incident.affected_other_note === '内部小工具' && r.body.incident.affected_systems.join() === 'BMS,其他', r.body);
    }
    check('发生时间晚于当前 → 400', (await register(T.a1, liveBody(U.d1, { occurred_at: ahead(30) }))).status === 400);
    check('发生时间格式不对 → 400', (await register(T.a1, liveBody(U.d1, { occurred_at: '2026/12/01 10:00' }))).status === 400);
    check('发生时间日历不合法 → 400', (await register(T.a1, liveBody(U.d1, { occurred_at: '2026-02-30 10:00' }))).status === 400);
    check('事后登记缺恢复时间 → 400', (await register(T.a1, liveBody(U.d1, { register_mode: 'after' }))).status === 400);
    check('事后登记恢复时间早于发生时间 → 400', (await register(T.a1, liveBody(U.d1, { register_mode: 'after', recovered_at: ago(200) }))).status === 400);
    check('事后登记恢复时间晚于当前 → 400', (await register(T.a1, liveBody(U.d1, { register_mode: 'after', recovered_at: ahead(10) }))).status === 400);

    // ===== 3 事发完整流 =====
    {
      const r = await register(T.a1, liveBody(U.d1));
      const id = r.body && r.body.incident && r.body.incident.id;
      check('事发登记 → 处理中，编号 GZ-xxxx，建单人 / 跟进人落库', r.status === 200 && r.body.incident.status === 'handling' && /^GZ-\d{4}$/.test(r.body.incident.code) && r.body.incident.creator_id === U.a1 && r.body.incident.handler_id === U.d1 && r.body.incident.recovered_at === null, r.body);
      check('登记写一条 register 事件', r.body.events.length === 1 && r.body.events[0].action === 'register' && r.body.events[0].to_status === 'handling' && r.body.events[0].operator_id === U.a1);
      check('登记后建单人可用动作含 reply / edit / resolve / archive_proxy / reassign / void', ['reply', 'edit', 'resolve', 'archive_proxy', 'reassign', 'void'].every((c) => r.body.actions.includes(c)) && !r.body.actions.includes('fill_cause'), r.body.actions);
      check('跟进人此刻可用动作含 reply / transfer，不含建单人动作', (await detail(T.d1, id)).actions.join() === 'reply,transfer', (await detail(T.d1, id)).actions);
      check('回复：跟进人可回复，状态不变，写 reply 事件', (await act(T.d1, id, 'reply', { content: '已定位，正在重启服务' })).status === 200 && (await detail(T.a1, id)).incident.status === 'handling');
      check('回复：建单人可回复多次', (await act(T.a1, id, 'reply', { content: '收到' })).status === 200 && (await act(T.a1, id, 'reply', { content: '再确认一下' })).status === 200);
      check('回复：无关用户 → 403', (await act(T.u1, id, 'reply', { content: 'x' })).status === 403);
      check('回复：其他管理员 → 403', (await act(T.a2, id, 'reply', { content: 'x' })).status === 403);
      check('回复：正文为空 → 400', (await act(T.d1, id, 'reply', { content: '  ' })).status === 400);
      check('填原因：处理中时 → 409 状态已变化', codeOf(await act(T.d1, id, 'fill_cause', FILL)) === 'INCIDENT_STATE_CHANGED');
      check('确认已解决：跟进人 → 403', (await act(T.d1, id, 'resolve', {})).status === 403);
      check('确认已解决：恢复时间早于发生时间 → 400', (await act(T.a1, id, 'resolve', { recovered_at: ago(200) })).status === 400);
      check('确认已解决：恢复时间晚于当前 → 400', (await act(T.a1, id, 'resolve', { recovered_at: ahead(20) })).status === 400);
      const rs = await act(T.a1, id, 'resolve', {});
      check('确认已解决（恢复时间缺省取当前）→ 待填原因，时长可算', rs.status === 200 && rs.body.incident.status === 'await_cause' && !!rs.body.incident.recovered_at && rs.body.incident.duration_minutes >= 90, rs.body.incident);
      check('确认已解决：重复提交 → 409', codeOf(await act(T.a1, id, 'resolve', {})) === 'INCIDENT_STATE_CHANGED');
      check('填原因：建单人 → 403', (await act(T.a1, id, 'fill_cause', FILL)).status === 403);
      check('填原因：非跟进人 → 403', (await act(T.d2, id, 'fill_cause', FILL)).status === 403);
      check('填原因：其他管理员 → 403', (await act(T.a2, id, 'fill_cause', FILL)).status === 403);
      check('填原因：缺原因类别 → 400', (await act(T.d1, id, 'fill_cause', { ...FILL, cause_category: '' })).status === 400);
      check('填原因：原因类别不合法 → 400', (await act(T.d1, id, 'fill_cause', { ...FILL, cause_category: 'bogus' })).status === 400);
      // 原型链键名不是合法类别（rules.js readCause 用自有属性判定）：400，记录仍在待填原因
      for (const proto of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
        check(`填原因：原因类别 ${proto} → 400，记录仍在待填原因`, (await act(T.d1, id, 'fill_cause', { ...FILL, cause_category: proto })).status === 400 && (await detail(T.a1, id)).incident.status === 'await_cause');
      }
      check('填原因：缺原因说明 → 400',(await act(T.d1, id, 'fill_cause', { ...FILL, cause_note: '' })).status === 400);
      check('填原因：缺处理方式 → 400', (await act(T.d1, id, 'fill_cause', { ...FILL, cause_handling: '' })).status === 400);
      const fl = await act(T.d1, id, 'fill_cause', { ...FILL, cause_measures: '加单测' });
      check('填原因 → 待确认，原因字段落库，事件带改动明细', fl.status === 200 && fl.body.incident.status === 'await_confirm' && fl.body.incident.cause_category_label === '程序缺陷' && fl.body.incident.cause_measures === '加单测'
        && fl.body.events.at(-1).action === 'fill_cause' && fl.body.events.at(-1).changes.some((c) => c.field === '原因类别' && c.old === null && c.new === '程序缺陷'), fl.body.events.at(-1));
      check('归档：跟进人 → 403', (await act(T.d1, id, 'archive', {})).status === 403);
      check('归档：其他管理员 → 403', (await act(T.a2, id, 'archive', {})).status === 403);
      const ar = await act(T.a1, id, 'archive', {});
      check('归档 → 已归档', ar.status === 200 && ar.body.incident.status === 'archived', ar.body.incident);
      check('事件顺序：register / reply×3 / resolve / fill_cause / archive', ar.body.events.map((e) => e.action).join() === 'register,reply,reply,reply,resolve,fill_cause,archive', ar.body.events.map((e) => e.action));
      check('已归档后编辑 / 回复 → 409', codeOf(await act(T.a1, id, 'edit', { title: `${TAG}x` })) === 'INCIDENT_STATE_CHANGED' && codeOf(await act(T.d1, id, 'reply', { content: 'x' })) === 'INCIDENT_STATE_CHANGED');
    }

    // ===== 4 事后流 + 退回重填 =====
    {
      const r = await register(T.a1, liveBody(U.d1, { register_mode: 'after', occurred_at: ago(300), recovered_at: ago(240) }));
      const id = r.body.incident.id;
      check('事后登记 → 直接待填原因，恢复时间落库，时长 60 分钟', r.status === 200 && r.body.incident.status === 'await_cause' && r.body.incident.duration_minutes === 60 && r.body.incident.register_mode === 'after', r.body.incident);
      // 四类「具体对象」必填：逐类校验，缺对象 400；补上才 200
      for (const code of ['server_hardware', 'resource_shortage', 'network', 'other']) {
        check(`原因类别 ${code} 缺具体对象 → 400`, (await act(T.d1, id, 'fill_cause', { ...FILL, cause_category: code })).status === 400);
      }
      const f1 = await act(T.d1, id, 'fill_cause', { ...FILL, cause_category: 'server_hardware', cause_object: '10.0.0.8 内存条故障' });
      check('服务器故障 + 具体对象 → 待确认', f1.status === 200 && f1.body.incident.status === 'await_confirm' && f1.body.incident.cause_object === '10.0.0.8 内存条故障');
      check('退回重填：不写理由 → 400', (await act(T.a1, id, 'reject_cause', {})).status === 400);
      check('退回重填：跟进人 → 403', (await act(T.d1, id, 'reject_cause', { reason: '不对' })).status === 403);
      const rj = await act(T.a1, id, 'reject_cause', { reason: '请补充是哪个部件' });
      check('退回重填 → 待填原因，已填内容保留', rj.status === 200 && rj.body.incident.status === 'await_cause' && rj.body.incident.cause_object === '10.0.0.8 内存条故障' && rj.body.incident.cause_note === FILL.cause_note, rj.body.incident);
      const f2 = await act(T.d1, id, 'fill_cause', { ...FILL, cause_category: 'network', cause_object: '机房到 BMS 的光纤中断', cause_note: '光纤被挖断' });
      check('再次填原因（换类别）→ 待确认，改动明细含前后值', f2.status === 200 && f2.body.events.at(-1).changes.some((c) => c.field === '原因类别' && c.old === '服务器或硬件故障' && c.new === '网络故障'), f2.body.events.at(-1).changes);
      check('不需要具体对象的类别，对象被清空', (await (async () => {
        const id2 = await toAwaitCause(U.d1);
        const f = await act(T.d1, id2, 'fill_cause', { ...FILL, cause_object: '多余' });
        return f.status === 200 && f.body.incident.cause_object === null;
      })()));
      check('归档', (await act(T.a1, id, 'archive', {})).body.incident.status === 'archived');
    }

    // ===== 5 复发退回 =====
    {
      const id = await toAwaitCause(U.d1);
      check('复发退回：不写理由 → 400', (await act(T.a1, id, 'recur', {})).status === 400);
      check('复发退回：跟进人 → 403', (await act(T.d1, id, 'recur', { reason: 'x' })).status === 403);
      const r = await act(T.a1, id, 'recur', { reason: '半小时后又不可用' });
      check('复发退回 → 处理中，恢复时间清空', r.status === 200 && r.body.incident.status === 'handling' && r.body.incident.recovered_at === null && r.body.incident.duration_minutes === null, r.body.incident);
      check('处理中不能复发退回 → 409', codeOf(await act(T.a1, id, 'recur', { reason: 'x' })) === 'INCIDENT_STATE_CHANGED');
    }

    // ===== 6 代为归档（两种来源）+ 重新打开 + 去标记 =====
    {
      const id = await newLive(U.d1);
      check('代为归档：不写理由 → 400', (await act(T.a1, id, 'archive_proxy', { recovered_at: ago(5) })).status === 400);
      check('代为归档：处理中缺恢复时间 → 400', (await act(T.a1, id, 'archive_proxy', { reason: '已确认恢复' })).status === 400);
      check('代为归档：跟进人 → 403', (await act(T.d1, id, 'archive_proxy', { reason: 'x', recovered_at: ago(5) })).status === 403);
      const r = await act(T.a1, id, 'archive_proxy', { reason: '跟进人联系不上，已确认恢复', recovered_at: ago(5) });
      check('处理中代为归档 → 已归档，恢复时间落库，标「未经跟进人确认」', r.status === 200 && r.body.incident.status === 'archived' && r.body.incident.unconfirmed_by_handler === true && !!r.body.incident.recovered_at, r.body.incident);
      check('重新打开：不写理由 → 400', (await act(T.a1, id, 'reopen', {})).status === 400);
      check('重新打开：跟进人 → 403', (await act(T.d1, id, 'reopen', { reason: 'x' })).status === 403);
      const ro = await act(T.a1, id, 'reopen', { reason: '原因还没填' });
      check('重新打开 → 待填原因，标记仍在', ro.status === 200 && ro.body.incident.status === 'await_cause' && ro.body.incident.unconfirmed_by_handler === true, ro.body.incident);
      const fl = await act(T.d1, id, 'fill_cause', FILL);
      check('跟进人再次填原因 → 标记去掉', fl.status === 200 && fl.body.incident.unconfirmed_by_handler === false && fl.body.incident.status === 'await_confirm', fl.body.incident);
      const id2 = await toAwaitCause(U.d1);
      const r2 = await act(T.a1, id2, 'archive_proxy', { reason: '跟进人长期未响应' });
      check('待填原因代为归档（无需恢复时间）→ 已归档，标记', r2.status === 200 && r2.body.incident.status === 'archived' && r2.body.incident.unconfirmed_by_handler === true, r2.body.incident);
      check('已归档不能再代为归档 → 409', codeOf(await act(T.a1, id2, 'archive_proxy', { reason: 'x' })) === 'INCIDENT_STATE_CHANGED');
      check('处理中重新打开 → 409', codeOf(await act(T.a1, await newLive(U.d1), 'reopen', { reason: 'x' })) === 'INCIDENT_STATE_CHANGED');
    }

    // ===== 7 转交 / 改派 =====
    {
      const id = await newLive(U.d1);
      check('转交：不写理由 → 400', (await act(T.d1, id, 'transfer', { handler_id: U.d2 })).status === 400);
      check('转交：建单人做跟进人动作 → 403', (await act(T.a1, id, 'transfer', { handler_id: U.d2, reason: 'x' })).status === 403);
      check('转交：新跟进人是查看者 → 400', (await act(T.d1, id, 'transfer', { handler_id: U.v1, reason: 'x' })).status === 400);
      check('转交：新跟进人是停用账号 → 400', (await act(T.d1, id, 'transfer', { handler_id: U.x1, reason: 'x' })).status === 400);
      check('转交：新跟进人是建单人 → 400', (await act(T.d1, id, 'transfer', { handler_id: U.a1, reason: 'x' })).status === 400);
      check('转交：新跟进人就是自己 → 400', (await act(T.d1, id, 'transfer', { handler_id: U.d1, reason: 'x' })).status === 400);
      const tr = await act(T.d1, id, 'transfer', { handler_id: U.d2, reason: '我今天休假' });
      check('转交 → 跟进人换成 D2，状态不变，事件带前后值', tr.status === 200 && tr.body.incident.handler_id === U.d2 && tr.body.incident.status === 'handling'
        && tr.body.events.at(-1).action === 'transfer' && tr.body.events.at(-1).note === '我今天休假' && tr.body.events.at(-1).changes[0].new === `${TAG}d2`, tr.body.events.at(-1));
      // 转出的人只读也管附件：转交前 D1 回复带的附件，转交后 D1 不能移除（详情 can_remove=false，接口 403）
      {
        const idA = await newLive(U.d1);
        const rpA = await mp(`/api/incidents/${idA}/actions/reply`, T.d1, { content: '转交前附件' }, [{ name: 'before-transfer.txt', content: 'x' }]);
        const attA = rpA.body && rpA.body.attachments && rpA.body.attachments.at(-1);
        check('转交前：上传者 D1 可移除自己的附件（can_remove=true）', rpA.status === 200 && attA && attA.can_remove === true, rpA.body && rpA.body.attachments);
        const trA = await act(T.d1, idA, 'transfer', { handler_id: U.d2, reason: '转交测附件' });
        const dA = await detail(T.d1, idA);
        const attA2 = dA.attachments.find((a) => a.id === attA.id);
        const rmA = await api('POST', `/api/incidents/attachments/${attA.id}/remove`, T.d1);
        check('转出的人不能移除自己转交前上传的附件：详情 can_remove=false、接口 403', trA.status === 200 && attA2 && attA2.can_remove === false && rmA.status === 403, { can: attA2 && attA2.can_remove, rm: rmA.status });
      }
      check('转出的人只读：不能回复 / 再转交（403），仍可查看（200）', (await act(T.d1, id, 'reply', { content: 'x' })).status === 403 && (await act(T.d1, id, 'transfer', { handler_id: U.d3, reason: 'x' })).status === 403 && (await api('GET', `/api/incidents/${id}`, T.d1)).status === 200);
      check('新跟进人可回复', (await act(T.d2, id, 'reply', { content: '我接手了' })).status === 200);
      check('改派：D2 不是建单人 → 403', (await act(T.d2, id, 'reassign', { handler_id: U.d3, reason: 'x' })).status === 403);
      check('改派：不写理由 → 400', (await act(T.a1, id, 'reassign', { handler_id: U.d3 })).status === 400);
      const rs = await act(T.a1, id, 'reassign', { handler_id: U.d3, reason: '换更熟的人' });
      check('改派 → 跟进人换成 D3', rs.status === 200 && rs.body.incident.handler_id === U.d3 && rs.body.events.at(-1).action === 'reassign');
      check('改派后原跟进人 D2 只读', (await act(T.d2, id, 'reply', { content: 'x' })).status === 403);
      const id2 = await toAwaitCause(U.d1);
      check('待填原因也可转交', (await act(T.d1, id2, 'transfer', { handler_id: U.d2, reason: 'x' })).status === 200);
      await act(T.d2, id2, 'fill_cause', FILL);
      check('待确认时转交 / 改派 → 409', codeOf(await act(T.d2, id2, 'transfer', { handler_id: U.d3, reason: 'x' })) === 'INCIDENT_STATE_CHANGED' && codeOf(await act(T.a1, id2, 'reassign', { handler_id: U.d3, reason: 'x' })) === 'INCIDENT_STATE_CHANGED');
    }

    // ===== 8 编辑 =====
    {
      const id = await newLive(U.d1);
      check('编辑：跟进人 → 403', (await act(T.d1, id, 'edit', { title: `${TAG}改` })).status === 403);
      check('编辑：无改动 → 400', (await act(T.a1, id, 'edit', {})).status === 400);
      check('编辑：处理中没有恢复时间却改恢复时间 → 400', (await act(T.a1, id, 'edit', { recovered_at: ago(5) })).status === 400);
      check('编辑：发生时间晚于当前 → 400', (await act(T.a1, id, 'edit', { occurred_at: ahead(10) })).status === 400);
      const ed = await act(T.a1, id, 'edit', { title: `${TAG}${SUFFIX}-改名`, phenomenon: '改后的现象', affected_systems: ['HRD', '电子签'] });
      const ev = ed.body.events.at(-1);
      check('编辑 → 字段更新，事件记前后值', ed.status === 200 && ed.body.incident.title.endsWith('改名') && ed.body.incident.affected_systems.join() === 'HRD,电子签'
        && ev.action === 'edit' && ev.changes.length === 3 && ev.changes.some((c) => c.field === '标题' && c.old.includes(TAG) && c.new.endsWith('改名')) && ev.changes.some((c) => c.field === '受影响系统' && c.old === 'BMS' && c.new === 'HRD、电子签'), ev);
      await act(T.a1, id, 'resolve', { recovered_at: ago(20) });
      check('编辑：恢复时间早于发生时间 → 400', (await act(T.a1, id, 'edit', { recovered_at: ago(200) })).status === 400);
      const er = await act(T.a1, id, 'edit', { recovered_at: ago(30) });
      check('编辑：已有恢复时间时可改恢复时间', er.status === 200 && er.body.events.at(-1).changes[0].field === '恢复时间', er.body.events.at(-1));
    }

    // ===== 9 作废 =====
    {
      const id = await newLive(U.d1);
      check('作废：不写理由 → 400', (await act(T.a1, id, 'void', {})).status === 400);
      check('作废：跟进人 → 403', (await act(T.d1, id, 'void', { reason: 'x' })).status === 403);
      const v = await act(T.a1, id, 'void', { reason: '误登记' });
      check('作废 → 已作废（终态）', v.status === 200 && v.body.incident.status === 'voided' && v.body.actions.length === 0, v.body);
      check('已作废不能再作废 / 回复 → 409', codeOf(await act(T.a1, id, 'void', { reason: 'x' })) === 'INCIDENT_STATE_CHANGED' && codeOf(await act(T.d1, id, 'reply', { content: 'x' })) === 'INCIDENT_STATE_CHANGED');
      const list = await api('GET', `/api/incidents?keyword=${encodeURIComponent(SUFFIX)}&pageSize=100`, T.a1);
      check('列表默认不含已作废', !list.body.items.some((x) => x.id === id));
      const lv = await api('GET', '/api/incidents?status=voided&pageSize=100', T.a1);
      check('列表按状态=已作废可查到', lv.body.items.some((x) => x.id === id));
      const ida = await toAwaitCause(U.d1);
      await act(T.d1, ida, 'fill_cause', FILL);
      await act(T.a1, ida, 'archive', {});
      check('已归档可作废', (await act(T.a1, ida, 'void', { reason: '归档错了' })).body.incident.status === 'voided');
    }

    // ===== 10 权限按用户表当前值判定（不用令牌里的角色）=====
    {
      const tokD1 = T.d1; // 令牌里是 user
      await dbRun("UPDATE users SET role = 'admin' WHERE id = ?", [U.d1]);
      const up = await register(tokD1, liveBody(U.d2));
      check('令牌里是开发者，库里已升为管理员 → 可登记', up.status === 200, up.body);
      await dbRun("UPDATE users SET role = 'user' WHERE id = ?", [U.d1]);
      check('库里降回开发者 → 不可登记', (await register(tokD1, liveBody(U.d2))).status === 403);
      await dbRun("UPDATE users SET role = 'viewer' WHERE id = ?", [U.a2]);
      check('令牌里是管理员，库里已降为查看者 → 不可登记', (await register(T.a2, liveBody(U.d2))).status === 403);
      await dbRun("UPDATE users SET role = 'admin' WHERE id = ?", [U.a2]);
      // 跟进人候选在转交时按当前值：把 D3 降为查看者后不能被转交
      await dbRun("UPDATE users SET role = 'viewer' WHERE id = ?", [U.d3]);
      const id = await newLive(U.d1);
      check('转交给库里已是查看者的账号 → 400', (await act(T.d1, id, 'transfer', { handler_id: U.d3, reason: 'x' })).status === 400);
      await dbRun("UPDATE users SET role = 'user' WHERE id = ?", [U.d3]);
    }

    // ===== 11 平台管理员代办 =====
    {
      const id = await newLive(U.d1);
      const rs = await act(T.sa, id, 'resolve', { recovered_at: ago(5) });
      const e1 = rs.body.events.at(-1);
      check('平台管理员代建单人确认已解决：事件记操作人=管理员本人 + 代办标记 + 代谁', rs.status === 200 && e1.operator_id === SUPER_ID && e1.by_super_admin === true && e1.on_behalf_of_id === U.a1 && e1.on_behalf_of_name === `${TAG}a1`, e1);
      const fl = await act(T.sa, id, 'fill_cause', FILL);
      const e2 = fl.body.events.at(-1);
      check('平台管理员代跟进人填原因：事件带代办标记，代跟进人', fl.status === 200 && e2.operator_id === SUPER_ID && e2.by_super_admin === true && e2.on_behalf_of_id === U.d1, e2);
      const ar = await act(T.sa, id, 'archive', {});
      check('平台管理员代归档 → 已归档', ar.status === 200 && ar.body.incident.status === 'archived' && ar.body.events.at(-1).by_super_admin === true);
      const rp = await act(T.sa, await newLive(U.d1), 'reply', { content: '管理员介入' });
      check('平台管理员回复：带代办标记（没有具体被代的人）', rp.status === 200 && rp.body.events.at(-1).by_super_admin === true && rp.body.events.at(-1).on_behalf_of_id === null, rp.body.events.at(-1));
      const idOwn = await newLive(U.d1, {}, T.sa);
      const own = await act(T.sa, idOwn, 'resolve', {});
      check('平台管理员自己登记的记录，做建单人动作不带代办标记', own.status === 200 && own.body.events.at(-1).by_super_admin === false && own.body.events.at(-1).on_behalf_of_id === null, own.body.events.at(-1));
      const idT = await newLive(U.d1);
      const tr = await act(T.sa, idT, 'transfer', { handler_id: U.d2, reason: '代转交' });
      check('平台管理员代跟进人转交', tr.status === 200 && tr.body.incident.handler_id === U.d2 && tr.body.events.at(-1).on_behalf_of_id === U.d1);
      check('候选：平台管理员也能代建单人改派', (await act(T.sa, idT, 'reassign', { handler_id: U.d3, reason: '代改派' })).status === 200);
      check('其他管理员（非平台管理员）做建单人动作仍 403', (await act(T.a2, idT, 'void', { reason: 'x' })).status === 403 && (await act(T.a2, idT, 'edit', { title: `${TAG}x` })).status === 403);
    }

    // ===== 12 附件 =====
    {
      const files = () => fs.readdirSync(INC_DIR).length;
      const n0 = files();
      const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a5c00000000049454e44ae426082', 'hex');
      const reg = await mp('/api/incidents', T.a1, { ...liveBody(U.d1) }, [{ name: '现场截图.png', content: png }, { name: '日志说明.txt', content: '日志内容-ABC' }]);
      const id = reg.body && reg.body.incident && reg.body.incident.id;
      check('登记带 2 个附件 → 200，附件行 2 条，中文名不乱码，图片标记', reg.status === 200 && reg.body.attachments.length === 2
        && reg.body.attachments.some((a) => a.original_name === '现场截图.png' && a.is_image === true) && reg.body.attachments.some((a) => a.original_name === '日志说明.txt' && a.is_image === false), reg.body);
      check('落盘 2 个文件，落盘名随机、不含原文件名', files() === n0 + 2 && fs.readdirSync(INC_DIR).every((f) => !f.includes('日志') && !f.includes('截图')));
      const txtId = reg.body.attachments.find((a) => a.original_name === '日志说明.txt').id;
      const dl = await download(txtId, T.u1);
      check('下载：任意登录用户 200 且内容一致', dl.status === 200 && dl.text === '日志内容-ABC', dl);
      check('下载：未登录被拒（401）', (await download(txtId, null)).status === 401);
      check('下载：不存在的附件 → 404', (await download(999999, T.a1)).status === 404);
      const rawFile = fs.readdirSync(INC_DIR)[0];
      const direct = await fetch(`${BASE}/uploads/incident/${rawFile}`);
      check('/uploads/incident/ 直链被拒（403）', direct.status === 403);
      const direct2 = await fetch(`${BASE}/uploads/%69ncident/${rawFile}`);
      check('/uploads/ 编码变体直链被拒（403）', direct2.status === 403);
      // 带附件的回复
      const nBefore = files();
      const rp = await mp(`/api/incidents/${id}/actions/reply`, T.d1, { content: '附上监控图' }, [{ name: 'monitor.png', content: png }]);
      check('回复带附件 → 200，挂在该事件上', rp.status === 200 && rp.body.attachments.length === 3 && rp.body.attachments.at(-1).event_id === rp.body.events.at(-1).id && files() === nBefore + 1, rp.body);
      const mine = rp.body.attachments.at(-1);
      // 失败路径不留文件
      const nFail = files();
      const bad1 = await mp(`/api/incidents/${id}/actions/reply`, T.d1, { content: '' }, [{ name: 'a.txt', content: 'x' }]);
      check('校验失败（正文为空）→ 400 且本次上传的文件被删', bad1.status === 400 && files() === nFail);
      const bad2 = await mp(`/api/incidents/${id}/actions/reply`, T.u1, { content: 'x' }, [{ name: 'a.txt', content: 'x' }]);
      check('权限失败 → 403 且本次上传的文件被删', bad2.status === 403 && files() === nFail);
      const bad3 = await mp('/api/incidents', T.u1, liveBody(U.d1), [{ name: 'a.txt', content: 'x' }]);
      check('非管理员带附件登记 → 403 且文件被删', bad3.status === 403 && files() === nFail);
      const bad3b = await mp('/api/incidents', T.a1, liveBody(U.d1, { title: '' }), [{ name: 'orphan-check.txt', content: 'x' }]);
      check('管理员带附件登记但校验失败（缺标题）→ 400，回读后无记录引用，文件被删', bad3b.status === 400 && files() === nFail
        && (await dbAll("SELECT COUNT(*) AS c FROM incident_attachments WHERE original_name = 'orphan-check.txt'"))[0].c === 0, bad3b.body);
      const manyFields = {}; for (let i = 0; i < 31; i++) manyFields[`extra_${i}`] = 'x';
      const bad3c = await mp(`/api/incidents/${id}/actions/reply`, T.d1, { content: 'x', ...manyFields }, [{ name: 'many-fields.txt', content: 'x' }]);
      await new Promise((r) => setTimeout(r, 600));   // 中止之后才写完的文件由存储层当场删，给它一点时间
      check('文本字段数超限（31 > 30）→ 400 INCIDENT_UPLOAD_INVALID，且不落盘', bad3c.status === 400 && bad3c.body && bad3c.body.code === 'INCIDENT_UPLOAD_INVALID' && files() === nFail, bad3c.body);
      const bad3d = await mp(`/api/incidents/${id}/actions/reply`, T.d1, { content: 'x'.repeat(70 * 1024) }, []);
      check('单个文本字段超过 64KB → 400 INCIDENT_UPLOAD_INVALID', bad3d.status === 400 && bad3d.body && bad3d.body.code === 'INCIDENT_UPLOAD_INVALID', bad3d.body);
      const bad4 = await mp(`/api/incidents/${id}/actions/reply`, T.d1, { content: 'x' }, [{ name: 'a.exe', content: 'x' }]);
      check('不在白名单的扩展名 → 400 且不落盘', bad4.status === 400 && files() === nFail, bad4.body);
      const six = Array.from({ length: 6 }, (_, i) => ({ name: `f${i}.txt`, content: 'x' }));
      const bad5 = await mp(`/api/incidents/${id}/actions/reply`, T.d1, { content: 'x' }, six);
      check('超过 5 个文件 → 400 且不落盘', bad5.status === 400 && files() === nFail, bad5.body);
      const big = Buffer.alloc(20 * 1024 * 1024 + 1024, 97);
      const bad6 = await mp(`/api/incidents/${id}/actions/reply`, T.d1, { content: 'x' }, [{ name: 'big.txt', content: big }]);
      check('单个超过 20MB → 400 且不落盘', bad6.status === 400 && files() === nFail, bad6.body);
      const zip = await mp(`/api/incidents/${id}/actions/reply`, T.d1, { content: '压缩包' }, [{ name: 'a.zip', content: 'PK' }]);
      check('.zip 可上传', zip.status === 200, zip.body);
      // 不带附件的动作收到文件 → 不留
      const nNo = files();
      const noAtt = await mp(`/api/incidents/${id}/actions/edit`, T.a1, { title: `${TAG}${SUFFIX}-附件改名` }, [{ name: 'a.txt', content: 'x' }]);
      check('不带附件的动作（编辑）收到文件：动作成功，文件不留', noAtt.status === 200 && files() === nNo, noAtt.body);
      // 移除
      check('移除附件：非上传者 → 403', (await api('POST', `/api/incidents/attachments/${mine.id}/remove`, T.a1)).status === 403);
      check('移除附件：无关用户 → 403', (await api('POST', `/api/incidents/attachments/${mine.id}/remove`, T.u1)).status === 403);
      const nRm = files();
      const rm = await api('POST', `/api/incidents/attachments/${mine.id}/remove`, T.d1);
      check('移除附件：上传者本人 → 200，列表里不再出现，写 remove_attachment 事件，物理文件删除', rm.status === 200 && !rm.body.attachments.some((a) => a.id === mine.id) && rm.body.events.at(-1).action === 'remove_attachment' && files() === nRm - 1, rm.body);
      check('移除后下载 → 404', (await download(mine.id, T.a1)).status === 404);
      check('重复移除 → 404', (await api('POST', `/api/incidents/attachments/${mine.id}/remove`, T.d1)).status === 404);
      const sa = await api('POST', `/api/incidents/attachments/${txtId}/remove`, T.sa);
      check('平台管理员可代移除他人附件，带代办标记', sa.status === 200 && sa.body.events.at(-1).by_super_admin === true && sa.body.events.at(-1).on_behalf_of_id === U.a1, sa.body.events.at(-1));
      // 归档后不能移除、不能带附件回复
      const idArch = await toAwaitCause(U.d1);
      const withAtt = await mp(`/api/incidents/${idArch}/actions/reply`, T.d1, { content: '带图' }, [{ name: 'k.txt', content: 'k' }]);
      const kId = withAtt.body.attachments[0].id;
      await act(T.d1, idArch, 'fill_cause', FILL);
      await act(T.a1, idArch, 'archive', {});
      check('已归档不能移除附件 → 409', codeOf(await api('POST', `/api/incidents/attachments/${kId}/remove`, T.d1)) === 'INCIDENT_STATE_CHANGED');
      const nArch = files();
      const late = await mp(`/api/incidents/${idArch}/actions/reply`, T.d1, { content: '晚了' }, [{ name: 'late.txt', content: 'x' }]);
      check('已归档回复带附件 → 409 且文件被删', late.status === 409 && files() === nArch);
      check('已归档的附件仍可下载', (await download(kId, T.u1)).status === 200);
    }

    // ===== 12b 历史异常台账下载（2026-12-11）=====
    {
      const ledger = path.join(__dirname, '..', 'downloads', 'incident', '系统运营异常记录_截止261210.xlsx');
      const sha = (buf) => require('crypto').createHash('sha256').update(buf).digest('hex');
      const want = sha(fs.readFileSync(ledger));
      const get = async (token, extraHeaders) => {
        const opts = { headers: { ...(extraHeaders || {}) } };
        if (token) opts.headers.Authorization = `Bearer ${token}`;
        const r = await fetch(`${BASE}/api/incidents/history-ledger/download`, opts);
        const buf = Buffer.from(await r.arrayBuffer());
        return { status: r.status, sha: sha(buf), cd: r.headers.get('content-disposition') || '', ct: r.headers.get('content-type') || '', text: buf.length < 4096 ? buf.toString('utf8') : '', h: r.headers };
      };
      const u = await get(T.u1);
      check('历史异常台账：普通登录用户 200，字节与仓库文件一致（sha256）', u.status === 200 && u.sha === want, { status: u.status });
      check('历史异常台账：附件形式下载，文件名带中文原名（RFC 5987）、类型为 xlsx', /^attachment/.test(u.cd)
        && u.cd.includes("filename*=UTF-8''" + encodeURIComponent('系统运营异常记录_截止261210.xlsx'))
        && u.ct.includes('spreadsheetml'), u);
      check('历史异常台账：查看者也能下载（与故障记录全员可见一致）', (await get(T.v1)).status === 200);
      const x = await get(T.x1);
      // 平台对无效令牌也回 403，只断状态码分不清拦人的是哪一道；核对提示文字钉住「账号停用」这道（codex 15 号建议）
      let xBody = null; try { xBody = JSON.parse(x.text); } catch (_) { xBody = null; }
      check('历史异常台账：停用账号被拒（403「账号已被禁用」）', x.status === 403 && !!xBody && xBody.error === '账号已被禁用', { status: x.status, text: x.text });
      check('历史异常台账：未登录被拒（401）', (await get(null)).status === 401);
      // 不支持区间请求：带 Range 也回整份 200，不出现 206 / 416 / Content-Range（codex 18R LOW）
      const rg = await get(T.u1, { Range: 'bytes=0-9' });
      check('历史异常台账：带 Range 请求仍回整份（200、字节一致、无 Content-Range）', rg.status === 200 && rg.sha === want && !rg.h.get('content-range'), { status: rg.status, cr: rg.h.get('content-range') });
      // 前置条件不满足：回自定义 412 JSON，不带附件头与文件元数据
      const pf = await get(T.u1, { 'If-Match': '"no-such-etag"' });
      let pfBody = null; try { pfBody = JSON.parse(pf.text); } catch (_) { pfBody = null; }
      //   ETag 可能存在：那是 Express 给 JSON 正文算的弱标签；断言它不是文件下载响应的那个
      const fileEtag = u.h.get('etag');
      check('历史异常台账：If-Match 不满足 → 412 自定义 JSON，无附件头、无文件的 ETag 与 Last-Modified',
        pf.status === 412 && !!pfBody && pfBody.code === 'INCIDENT_HISTORY_LEDGER_PRECONDITION_FAILED' && !pf.cd
          && !!fileEtag && pf.h.get('etag') !== fileEtag && !pf.h.get('last-modified'),
        { status: pf.status, text: pf.text, cd: pf.cd, etag: pf.h.get('etag'), fileEtag });
    }

    // ===== 13 通知（钉钉替身）=====
    {
      const cfg = await api('PUT', '/api/admin/dingtalk-config', T.sa, { app_key: 'k', app_secret: 's', robot_code: 'r', platform_base_url: 'http://platform.test:8080' });
      check('钉钉配置写入替身实例', cfg.status === 200, cfg.body);
      for (const k of ['a1', 'd1', 'd3', 'a2']) await dbRun('UPDATE users SET phone = ? WHERE id = ?', [`1380000${String(U[k]).padStart(4, '0').slice(-4)}`, U[k]]);
      const id = await newLive(U.d1);
      const stubLog = path.join(DATA_DIR, STUB_LOG_FILE);
      const sentCount = () => (fs.existsSync(stubLog) ? fs.readFileSync(stubLog, 'utf8').split('\n').filter((l) => l.includes('oToMessages/batchSend')).length : 0);
      const s0 = sentCount();
      check('读已读：尚未通知 → 400', (await api('GET', `/api/incidents/${id}/notify-read-status?recipient=${U.d1}`, T.a1)).status === 400);
      check('通知：建单人发给跟进人 → 200 + message_key', await (async () => {
        const r = await api('POST', `/api/incidents/${id}/notify`, T.a1, { recipient_id: U.d1 });
        return r.status === 200 && r.body.success === true && !!r.body.message_key;
      })());
      check('通知走替身：外部调用日志里多了 1 条 batchSend', sentCount() === s0 + 1, [s0, sentCount()]);
      const d = await detail(T.a1, id);
      const hs = d.notifications.find((n) => n.slot === 'handler');
      check('详情通知行：跟进人一行 status=sent、可发送；建单人一行未发送、建单人自己不能发给自己', hs.status === 'sent' && hs.recipient_id === U.d1 && hs.can_send === true
        && d.notifications.find((n) => n.slot === 'creator').status === 'not_sent' && d.notifications.find((n) => n.slot === 'creator').can_send === false, d.notifications);
      const rowDb = (await dbAll('SELECT notify_status, message_key, read_at FROM incident_notifications WHERE incident_id = ? AND recipient_id = ?', [id, U.d1]))[0];
      check('通知表写入 sent + message_key', rowDb && rowDb.notify_status === 'sent' && !!rowDb.message_key && rowDb.read_at === null, rowDb);
      // [2026-12-16] 通知留痕：每次发送追加一条 action=notify 事件（状态不变），时间线显示「发送通知」
      const nEv = d.events.filter((e) => e.action === 'notify');
      check('通知写一条时间线事件、不改记录状态', nEv.length === 1 && d.incident.status === 'handling' && nEv[0].from_status === 'handling' && nEv[0].to_status === 'handling'
        && nEv[0].action_label === '发送通知' && nEv[0].operator_id === U.a1 && nEv[0].by_super_admin === false
        && nEv[0].note.startsWith('发给跟进人 ') && nEv[0].note.endsWith('：成功'), nEv);
      const again = await api('POST', `/api/incidents/${id}/notify`, T.a1, { recipient_id: U.d1 });
      check('重新通知 → 200，通知表仍只有一行', again.status === 200 && (await dbAll('SELECT COUNT(*) AS c FROM incident_notifications WHERE incident_id = ?', [id]))[0].c === 1);
      check('通知：跟进人发给建单人 → 200', (await api('POST', `/api/incidents/${id}/notify`, T.d1, { recipient_id: U.a1 })).status === 200);
      check('通知：跟进人不能发给自己（建单人侧才能发给跟进人）→ 403', (await api('POST', `/api/incidents/${id}/notify`, T.d1, { recipient_id: U.d1 })).status === 403);
      check('通知：无关用户 → 403', (await api('POST', `/api/incidents/${id}/notify`, T.u1, { recipient_id: U.d1 })).status === 403);
      check('通知：其他管理员 → 403', (await api('POST', `/api/incidents/${id}/notify`, T.a2, { recipient_id: U.d1 })).status === 403);
      check('通知：平台管理员两行都可发', (await api('POST', `/api/incidents/${id}/notify`, T.sa, { recipient_id: U.d1 })).status === 200 && (await api('POST', `/api/incidents/${id}/notify`, T.sa, { recipient_id: U.a1 })).status === 200);
      const notifyEvs = async () => (await detail(T.a1, id)).events.filter((e) => e.action === 'notify');
      const evBefore = await notifyEvs();   // 5 条：两次建单人发跟进人、跟进人发建单人、平台管理员两行各一
      {
        const sa = evBefore.filter((e) => e.operator_id === SUPER_ID);
        check('通知留痕：重发、互发、平台管理员代发各一条（共 5 条，重发不覆盖）', evBefore.length === 5, evBefore.map((e) => e.note));
        check('通知留痕：平台管理员代发记代办（发给跟进人代建单人、发给建单人代跟进人）', sa.length === 2 && sa.every((e) => e.by_super_admin === true)
          && sa[0].on_behalf_of_id === U.a1 && sa[1].on_behalf_of_id === U.d1, sa);
      }
      check('通知：收件人不是当前跟进人或建单人 → 400', (await api('POST', `/api/incidents/${id}/notify`, T.a1, { recipient_id: U.u1 })).status === 400);
      check('通知：缺收件人 → 400', (await api('POST', `/api/incidents/${id}/notify`, T.a1, {})).status === 400);
      const rd = await api('GET', `/api/incidents/${id}/notify-read-status?recipient=${U.d1}`, T.a1);
      check('查询已读：替身无已读记录 → 200，read=false', rd.status === 200 && rd.body.read === false && rd.body.recipient === U.d1, rd.body);
      check('查询已读：recipient 缺失 → 400', (await api('GET', `/api/incidents/${id}/notify-read-status`, T.a1)).status === 400);
      // [codex 故障记录 16 号 L-2] 放在全部被拒请求（403×4、400×2）与查询已读之后，按事件编号集合比较
      {
        const evNow = await notifyEvs();
        check('通知留痕：被拒的发送（403/400）与查询已读都不写事件（事件编号集合不变）',
          evNow.map((e) => e.id).join(',') === evBefore.map((e) => e.id).join(','), [evBefore.map((e) => e.id), evNow.map((e) => e.id)]);
      }
      // 转交后「跟进人那一行」显示新跟进人，状态按新收件人算
      await act(T.d1, id, 'transfer', { handler_id: U.d3, reason: '换人' });
      const d2 = await detail(T.a1, id);
      const hs2 = d2.notifications.find((n) => n.slot === 'handler');
      check('转交后通知行的跟进人换成新跟进人、状态回到未发送', hs2.recipient_id === U.d3 && hs2.status === 'not_sent', hs2);
      {
        // [codex 故障记录 16 号 L-2] 逐条核：转交前发给原跟进人的 3 条事件，编号与全文在转交后原样保留，收件人是原跟进人
        const key = (e) => `${e.id}|${e.note}`;
        const toOld = evBefore.filter((e) => e.note.startsWith('发给跟进人 '));
        const kept = d2.events.filter((e) => e.action === 'notify' && e.note.startsWith('发给跟进人 '));
        const nowHandlerName = (hs2.recipient_name || '').trim();
        check('转交后发给原跟进人的通知仍在时间线（用户 12-16 报的场景）：3 条编号与全文不变，且不是新跟进人',
          toOld.length === 3 && kept.map(key).join('\n') === toOld.map(key).join('\n')
          && (!nowHandlerName || kept.every((e) => !e.note.includes(`发给跟进人 ${nowHandlerName}：`))), [toOld.map(key), kept.map(key), nowHandlerName]);
      }
      // 发送失败也留痕：新跟进人没有手机号 → 502，时间线恰好追加一条「失败（原因）」（用户 12-16 定括号写法，一句只留一个冒号）
      const evBeforeFail = await notifyEvs();
      await dbRun('UPDATE users SET phone = NULL WHERE id = ?', [U.d3]);
      const nf = await api('POST', `/api/incidents/${id}/notify`, T.a1, { recipient_id: U.d3 });
      await dbRun('UPDATE users SET phone = ? WHERE id = ?', [`1380000${String(U.d3).padStart(4, '0').slice(-4)}`, U.d3]);
      {
        const evAfterFail = await notifyEvs();
        const added = evAfterFail.filter((e) => !evBeforeFail.some((b) => b.id === e.id));
        const failEv = added[0];
        check('发送失败 → 502，时间线恰好追加一条「失败（原因）」，操作者为建单人、收件人为新跟进人',
          nf.status === 502 && added.length === 1 && failEv.operator_id === U.a1 && failEv.by_super_admin === false
          && failEv.note.startsWith('发给跟进人 ') && /：失败（[^）]*未绑定手机号[^）]*）$/.test(failEv.note) && (failEv.note.match(/：/g) || []).length === 1,
          [nf.status, added.map((e) => e.note)]);
      }
      {
        const { sanitizeAuditText, buildNotifyNote } = require('../routes/incident/notify');
        const s = sanitizeAuditText('钉钉报错 13812345678 token=' + 'a'.repeat(40) + '\n第二行', 200);
        check('留痕文本清洗：掩手机号、替换长 hash 串、去换行', s.includes('138****5678') && s.includes('[hash]') && !s.includes('\n') && !s.includes('13812345678'), s);
        // [codex 故障记录 16 号 M-2] 钉钉真实提示自带全角冒号（server.js sendIssueDingtalkRaw「钉钉用户查询失败：」「重试取 token 失败：」）
        const n1 = buildNotifyNote('handler', { id: 9, display_name: '张三' }, { ok: false, reason: 'network', body: { error: '钉钉用户查询失败：网络异常,请稍后手动重试' } });
        const n2 = buildNotifyNote('handler', { id: 9, display_name: '张三' }, { ok: false, reason: 'network', body: { error: '重试取 token 失败：connect ECONNREFUSED 10.0.0.1:443' } });
        const n3 = buildNotifyNote('creator', { id: 8, display_name: '李四' }, { ok: true, message_key: 'k' });
        const n4 = buildNotifyNote('creator', { id: 8, display_name: '' }, { ok: false, reason: 'no_config' });
        check('留痕文本：原因里的全角冒号换成逗号，整句只留一个冒号',
          n1 === '发给跟进人 张三：失败（钉钉用户查询失败，网络异常,请稍后手动重试）' && (n1.match(/：/g) || []).length === 1, n1);
        check('留痕文本：半角冒号（地址端口）原样保留', n2 === '发给跟进人 张三：失败（重试取 token 失败，connect ECONNREFUSED 10.0.0.1:443）', n2);
        check('留痕文本：成功写法、无姓名回退 user#id、无提示回退 reason', n3 === '发给建单人 李四：成功' && n4 === '发给建单人 user#8：失败（no_config）', [n3, n4]);
      }
      // 查已读只给建单人、当前跟进人、平台管理员
      check('查已读：转出的跟进人 → 403', (await api('GET', `/api/incidents/${id}/notify-read-status?recipient=${U.a1}`, T.d1)).status === 403);
      check('查已读：查看者（无关用户）→ 403', (await api('GET', `/api/incidents/${id}/notify-read-status?recipient=${U.a1}`, T.u1)).status === 403);
      check('查已读：其他管理员 → 403', (await api('GET', `/api/incidents/${id}/notify-read-status?recipient=${U.a1}`, T.a2)).status === 403);
      check('查已读：建单人、新跟进人、平台管理员都能查（通知过的建单人行 → 200）', (await api('GET', `/api/incidents/${id}/notify-read-status?recipient=${U.a1}`, T.a1)).status === 200
        && (await api('GET', `/api/incidents/${id}/notify-read-status?recipient=${U.a1}`, T.d3)).status === 200
        && (await api('GET', `/api/incidents/${id}/notify-read-status?recipient=${U.a1}`, T.sa)).status === 200);
      const dq = await detail(T.d1, id);
      check('详情 can_query_read：转出的跟进人 false、建单人 true、平台管理员 true、查看者 false', dq.notifications.every((n) => n.can_query_read === false)
        && (await detail(T.a1, id)).notifications.every((n) => n.can_query_read === true)
        && (await detail(T.sa, id)).notifications.every((n) => n.can_query_read === true)
        && (await detail(T.u1, id)).notifications.every((n) => n.can_query_read === false));
      // 收件人未启用
      await dbRun("UPDATE users SET status = 'disabled' WHERE id = ?", [U.d3]);
      check('通知：收件人未启用 → 400', (await api('POST', `/api/incidents/${id}/notify`, T.a1, { recipient_id: U.d3 })).status === 400);
      await dbRun("UPDATE users SET status = 'active' WHERE id = ?", [U.d3]);
      // 归档后 409
      const idA = await toAwaitCause(U.d1);
      await act(T.d1, idA, 'fill_cause', FILL);
      await act(T.a1, idA, 'archive', {});
      const na = await api('POST', `/api/incidents/${idA}/notify`, T.a1, { recipient_id: U.d1 });
      check('已归档不能发通知 → 409', na.status === 409, na.body);
      check('已归档详情里通知行不可发送', (await detail(T.a1, idA)).notifications.every((n) => n.can_send === false));
      const archNotes = (await detail(T.u1, idA)).notifications;
      check('已归档记录详情里两行通知仍在（跟进人、建单人），查看者也能看到状态', archNotes.length === 2 && archNotes.map((n) => n.slot).sort().join() === 'creator,handler' && archNotes.every((n) => typeof n.status === 'string'), archNotes);
      const idV = await newLive(U.d1);
      await act(T.a1, idV, 'void', { reason: '误登记' });
      check('已作废不能发通知 → 409', (await api('POST', `/api/incidents/${idV}/notify`, T.a1, { recipient_id: U.d1 })).status === 409);
      // 消息正文
      const { buildMarkdown } = require('../routes/incident/notify');
      const md = buildMarkdown({ id: 7, title: '登录页打不开', status: 'await_cause' }, 'handler', 'http://platform.test:8080/');
      check('消息正文：【故障记录】GZ-0007 标题 + 当前状态 + 一句要做的事 + 链接', md.includes('【故障记录】GZ-0007 登录页打不开') && md.includes('待填原因') && md.includes('请填写原因') && md.includes('http://platform.test:8080/Incident_Record.html?incident=7'), md);
      check('消息正文：取不到平台地址就不带链接', !buildMarkdown({ id: 7, title: 't', status: 'handling' }, 'creator', '').includes('Incident_Record.html'));
    }

    // ===== 14 列表筛选 =====
    {
      const sys = await register(T.a1, liveBody(U.d1, { affected_systems: ['RPA程序'], occurred_at: '2026-01-05 08:00' }));
      const idS = sys.body.incident.id;
      const tag = sys.body.incident.title;
      const q = (qs) => api('GET', `/api/incidents?${qs}&pageSize=100`, T.a1).then((r) => r.body.items.map((x) => x.id));
      check('筛选：关键字（标题）', (await q(`keyword=${encodeURIComponent(tag)}`)).join() === String(idS));
      check('筛选：关键字（编号 GZ-xxxx）', (await q(`keyword=${sys.body.incident.code}`)).includes(idS));
      check('筛选：受影响系统', (await q(`affected_system=${encodeURIComponent('RPA程序')}&keyword=${SUFFIX}`)).join() === String(idS));
      check('筛选：状态', (await q(`status=handling&keyword=${SUFFIX}`)).includes(idS) && !(await q(`status=archived&keyword=${encodeURIComponent(tag)}`)).includes(idS));
      check('筛选：发生时间段', (await q(`occurred_from=2026-01-05&occurred_to=2026-01-05&keyword=${SUFFIX}`)).join() === String(idS) && (await q(`occurred_from=2026-01-06&keyword=${encodeURIComponent(tag)}`)).length === 0);
      check('筛选：与我有关（建单人 / 跟进人）', (await q(`mine=1&keyword=${encodeURIComponent(tag)}`)).includes(idS) && (await api('GET', `/api/incidents?mine=1&keyword=${encodeURIComponent(tag)}`, T.d1)).body.items.some((x) => x.id === idS) && !(await api('GET', `/api/incidents?mine=1&keyword=${encodeURIComponent(tag)}`, T.u1)).body.items.some((x) => x.id === idS));
      check('筛选：原因类别', await (async () => {
        const id = await toAwaitCause(U.d1);
        await act(T.d1, id, 'fill_cause', { ...FILL, cause_category: 'data_issue' });
        return (await q(`cause_category=data_issue&keyword=${SUFFIX}`)).includes(id) && !(await q(`cause_category=network&keyword=${SUFFIX}`)).includes(id);
      })());
      check('筛选：状态值不合法 → 400', (await api('GET', '/api/incidents?status=bogus', T.a1)).status === 400);
      const page = await api('GET', `/api/incidents?keyword=${SUFFIX}&pageSize=2&page=1`, T.a1);
      check('分页：pageSize=2，total 大于 2', page.body.items.length === 2 && page.body.total > 2 && page.body.pageSize === 2, page.body.total);
      check('详情：不存在 / 非法 id → 404', (await api('GET', '/api/incidents/99999999', T.a1)).status === 404 && (await api('GET', '/api/incidents/abc', T.a1)).status === 404);
      check('不支持的动作 → 404', (await act(T.a1, idS, 'bogus', {})).status === 404);
    }
  } catch (e) {
    check('执行异常', false, e.message + '\n' + (e.stack || ''));
  } finally {
    try {
      const errs = await cleanup();
      check('清理测试数据（记录 / 附件文件 / 账号 / 钉钉配置）', errs.length === 0, errs.join('；'));
      const left = await dbAll('SELECT COUNT(*) AS c FROM incidents WHERE title LIKE ?', [`${TAG}%`]);
      check('清理后无测试记录残留', left[0].c === 0);
    } catch (e) { check('清理自身异常', false, e.message); }
    try { await fx.teardown(); } catch (e) { check('teardown（收掉自起实例）', false, e.message); }
  }
  console.log('─────── 故障记录 verify-incident-api 结果 ───────');
  results.forEach((l) => console.log(l));
  console.log(`\n总判定：${fail === 0 ? '✅ PASS' : '❌ FAIL'}（${pass} 通过 / ${fail} 失败，共 ${pass + fail} 条断言）`);
  fx.finish(fail === 0 ? 0 : 1);
})().catch(async (e) => {
  console.error('verify-incident-api 启动失败：', e && e.stack || e);
  try { await fx.teardown(); } catch (_) { /* 已在报错路径 */ }
  process.exit(1);
});

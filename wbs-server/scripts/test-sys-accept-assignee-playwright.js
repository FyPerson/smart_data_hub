// #303 指定验收人，方案 v1.2 第七节 B 组。node wbs-server/scripts/test-sys-accept-assignee-playwright.js
// test-env 临时实例，Chromium 真页面和真实路由。两名普通管理员都不叫 admin，避免平台管理员的全量待办掩盖改派错误。
// 只在实例库造本次账号、模拟资格变化，建单 / 改派 / 清空 / 重开走浏览器，准备流转走真实 API。
'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const sqlite3 = require('sqlite3');
const { chromium } = require('playwright');
const testEnv = require('./lib/test-env');

const names = { creator: '建单甲', old: '验收<乙>&', other: '接手丙', stale: '已停用丁', dev: '开发戊', liaison: '对接己' };
const users = {};
const errors = [];
let db, browser, page, base, tag, passed = 0, actionOrderChecked = 0;
const run = (sql, args = []) => new Promise((resolve, reject) =>
  db.run(sql, args, function (e) { e ? reject(e) : resolve(this); }));
const all = (sql, args = []) => new Promise((resolve, reject) =>
  db.all(sql, args, (e, rows) => e ? reject(e) : resolve(rows)));
const get = async (sql, args) => (await all(sql, args))[0];
const issue = id => get('SELECT * FROM sys_issues WHERE id=?', [id]);
const history = id => all("SELECT summary, operator_name FROM sys_issue_timeline WHERE issue_id=? AND action_code='set_accept_assignee' ORDER BY id", [id]);
const row = id => page.locator(`#siTbody tr[onclick="siOpenDrawer(${id})"]`);
const selector = '#siModalOverlay.open select#f_accept_assignee_id';
const confirm = () => page.locator('#siModalOverlay.open #siMConfirm');
const pending = () => page.locator('#siStatsRow .u-stat-card:has(.u-stat-label:text-is("待我处理"))');
const events = [];
function pass(label) {
  passed++;
  console.log(`[通过] ${label}`);
}

async function setup() {
  tag = 'aapw-' + randomUUID().slice(0, 12);
  const env = testEnv.env();
  assert.equal(env.live, false, '只支持临时实例');
  base = env.baseUrl;
  db = await new Promise((resolve, reject) => {
    const d = new sqlite3.Database(env.dbPath, sqlite3.OPEN_READWRITE, e => e ? reject(e) : resolve(d));
  });
  assert.deepEqual(await all('SELECT instance_id FROM _sdh_instance'), [{ instance_id: env.instance }], '服务与实例库身份一致');
  for (const [key, name] of Object.entries(names)) {
    const role = ['dev', 'liaison'].includes(key) ? 'user' : 'admin';
    const r = await run("INSERT INTO users(username,password,display_name,role,status) VALUES (?,?,?,?,'active')",
      [`${tag}-${key}`, 'unused-test-hash', name, role]);
    users[key] = r.lastID;
  }
  browser = await chromium.launch({ headless: true });
}

// 限定本次新增账号及其名下的新单，也覆盖页面已提交、脚本在读取回包前失败的路径。
async function cleanup() {
  const ids = users.creator ? await all('SELECT id FROM sys_issues WHERE created_by=?', [users.creator]) : [];
  for (const { id } of ids) {
    for (const table of ['sys_issue_dev_events', 'sys_issue_dev_commits', 'sys_issue_dev_assignees', 'sys_issue_timeline']) {
      await run(`DELETE FROM ${table} WHERE issue_id=?`, [id]);
    }
    await run('DELETE FROM sys_issues WHERE id=? AND created_by=?', [id, users.creator]);
  }
  for (const [key, id] of Object.entries(users)) await run('DELETE FROM users WHERE id=? AND username=?', [id, `${tag}-${key}`]);
  assert.equal((await all('SELECT id FROM users WHERE username LIKE ?', [`${tag}-%`])).length, 0, '合成账号已清理');
  if (users.creator) assert.equal((await all('SELECT id FROM sys_issues WHERE created_by=?', [users.creator])).length, 0, '合成单据已清理');
}

async function login(key) {
  if (page) await page.context().close();
  const uid = users[key];
  const token = await testEnv.signToken(uid);
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'Asia/Shanghai' });
  page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', e => errors.push(`页面异常 ${e.name}`));
  page.on('console', m => { if (m.type() === 'error') errors.push(`控制台报错 ${m.location().lineNumber}`); });
  page.on('requestfailed', r => errors.push(`请求失败 ${r.method()} ${new URL(r.url()).pathname}`));
  page.on('response', r => { if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${new URL(r.url()).pathname}`); });
  await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.fallback() : route.abort());
  await page.goto(`${base}/login.html`);
  await page.evaluate(t => localStorage.setItem('token', t), token);
  await page.goto(`${base}/Sys_Iteration.html`);
  await page.waitForFunction(id => currentUser?.id === id && META_OK && document.querySelector('#siStatsRow .u-stat-num'), uid);
  pass(`${names[key]}登录`);
}

async function post(id, action, fields, actor = 'creator') {
  const r = await fetch(`${base}/api/sys-issues/${id}/${action}`, {
    method: 'POST', headers: { Authorization: `Bearer ${await testEnv.signToken(users[actor])}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(fields), signal: AbortSignal.timeout(15000), redirect: 'error',
  });
  const result = await r.json();
  assert.equal(r.status, 200, `[夹具] ${action} 应成功，实得 ${r.status} ${result.code || ''}`);
  return result;
}

async function prepareVerification(id) {
  await post(id, 'intake-accept', {});
  await post(id, 'assign', { assigned_to: users.dev });
  const future = await get("SELECT strftime('%Y-%m-%d %H:%M','now','localtime','+5 days') AS eta");
  await post(id, 'estimate', { dev_estimated_at: future.eta }, 'dev');
  const r = await post(id, 'submit', {
    mode: 'no_code', no_code_reason: '校正测试配置', self_tested: true,
    test_env_deployed: true, bug_cause_note: '配置错误',
  }, 'dev');
  assert.equal(r.main_status, '待验证', '在册开发提交后进入待验收');
}

async function openDrawer(id) {
  await row(id).locator('td:nth-child(5)').click();
  await page.waitForFunction(n => siDetail?.issue?.id === n && document.querySelector('#siDrawer.open #siDActions'), id);
}
async function closeDrawer() {
  await page.locator('#siDrawer .si-close').click();
  await page.locator('#siDrawer.open').waitFor({ state: 'detached' });
}
async function cancel() {
  await page.locator('#siModalOverlay.open').getByRole('button', { name:'取消', exact:true }).click();
  await page.locator('#siModalOverlay.open').waitFor({ state: 'detached' });
}

async function expectList(id, key, invalid = false) {
  const cell = row(id).locator('td.si-accept-creator');
  const byline = cell.locator('.si-accept-byline');
  assert.equal(await cell.isVisible(), true, '[列表] 目标单建单人列可见');
  assert.ok((await cell.innerText()).includes(names.creator), '[列表] 保留建单人');
  if (!key) {
    assert.equal(await byline.count(), 0, '[列表] 该状态不显示验收人小字');
  } else {
    assert.equal(await byline.isVisible(), true, '[列表] 小字可见');
    assert.equal(await byline.innerText(), invalid ? '验收人已失效' : `验收：${names[key]}`, '[列表] 姓名或失效警示');
    assert.equal(await cell.locator('.si-accept-invalid').count(), invalid ? 1 : 0, '[列表] 警示样式');
  }
  pass(`[列表] ${invalid ? '失效警示' : key ? '当前验收人' : '隐藏小字'}`);
}

async function expectDetail(id, key, { invalid = false, terminal = false, member = false } = {}) {
  const panel = page.locator('#siDrawer.open .si-accept-detail');
  const name = panel.locator('.si-accept-name');
  const text = key ? names[key] + (invalid ? '（原指定人已失效）' : '') : '建单人验收';
  assert.equal(await name.isVisible(), true, '[详情] 验收人一格可见');
  assert.equal(await name.innerText(), text, '[详情] 姓名、失效提示或建单人验收');
  assert.equal(await panel.locator('.si-accept-invalid').count(), invalid ? 1 : 0, '[详情] 失效与历史样式');
  assert.equal(await page.locator('#siAcceptAssigneeOpen').isVisible(), !terminal && !member, '[详情] 仅非终态且当前人为管理员时显示改派按钮');
  // 用户 12-17 定：按钮在顶部操作栏、紧跟状态动作之后，验收人一格只显示姓名。
  assert.equal(await panel.locator('button').count(), 0, '[详情] 验收人一格不放按钮');
  if (!terminal && !member) {
    const pos = await page.evaluate(() => {
      const bs = [...document.querySelectorAll('#siDrawer.open #siDActions button')];
      const i = bs.findIndex(b => b.id === 'siAcceptAssigneeOpen');
      // 拉群按钮也走 siDoAction('create-chat')，但不是状态动作。
      const isState = b => { const oc = b.getAttribute('onclick') || ''; return /^(siDoAction|siModalHotfix)\(/.test(oc) && !oc.startsWith("siDoAction('create-chat'"); };
      return { i, before: bs.slice(0, i).filter(isState).length, after: bs.slice(i + 1).filter(isState).length, prevState: i > 0 && isState(bs[i - 1]),
        chat: bs.findIndex(b => ['拉群讨论', '已建群'].includes(b.textContent.trim())),
        bar: bs.map(b => `${b.textContent.trim()}=${(b.getAttribute('onclick') || '').slice(0, 30)}`) };
    });
    assert.ok(pos.i >= 0, '[详情] 改派按钮在顶部操作栏');
    assert.ok(pos.after === 0 && (pos.before === 0 || pos.prevState), `[详情] 改派按钮紧跟状态动作之后（${JSON.stringify(pos)}）`);
    // 拉群按钮常驻（可拉 / 已建群 / 置灰三态），指定验收人必须在它之前（codex 678 号 L-1）。
    assert.ok(pos.chat > pos.i, `[详情] 改派按钮在拉群之前（${JSON.stringify(pos)}）`);
    if (pos.before > 0) actionOrderChecked++;
  }
  const stored = await issue(id);
  assert.deepEqual([stored.accept_assignee_id, stored.accept_assignee_name], key ? [users[key], names[key]] : [null, null], '[详情] 与数据库两列一致');
  pass(`[详情] ${member ? '在册开发可看不可改派' : terminal ? '终态仅历史姓名' : invalid ? '原指定人已失效' : text}`);
}

async function expectHistory(id, expected) {
  const notes = await page.locator('#siDBody .si-tl-body').evaluateAll(rows => rows
    .filter(r => r.querySelector('.si-tl-evt')?.textContent.trim() === '指定验收人')
    .map(r => ({
      text: [...r.childNodes].filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.textContent).join('').trim(),
      actor: r.querySelector('.si-tl-op')?.textContent.trim(),
      gray: r.querySelector('.si-tl-evt').classList.contains('si-tl-gray'),
      visible: r.getClientRects().length > 0,
    })));
  assert.deepEqual(notes, expected.map(([text, actor]) => ({ text, actor:`· ${names[actor]}`, gray:true, visible:true })), '[时间线] 灰色指定验收人标签、摘要、操作人和先后顺序');
  assert.deepEqual(await history(id), expected.map(([text, actor]) => ({ summary:text, operator_name:names[actor] })), '[时间线] 库中按序保留同样的摘要和操作人');
  pass(`[时间线] ${expected.at(-1)?.[0] || '未指定无记录'}`);
}

async function expectPending(count, group, active = false) {
  const card = pending();
  if (count === 0 && !active) {
    assert.equal(await card.count(), 0, '[待办] 当前账号无待办，卡片收起');
  } else {
    assert.equal(await card.isVisible(), true, '[待办] 卡片可见');
    assert.equal(await card.locator('.u-stat-num').innerText(), String(count), '[待办] 卡片计数');
    const title = await card.getAttribute('title');
    assert.equal(title.split('（')[0], count ? `${group} ${count}` : '暂无', '[待办] 提示分组与数量');
    assert.equal(await card.getAttribute('aria-pressed'), String(active), '[待办] 保持筛选选择');
  }
  pass(`[待办] ${group || '无'} ${count}${active ? '，筛选激活' : ''}`);
}

async function options(mode, current) {
  const select = page.locator(selector);
  await page.locator(`${selector}:enabled`).waitFor();
  const choices = await select.evaluate(s => [...s.options].map(o => ({ value:o.value, label:o.text, selected:o.selected, disabled:o.disabled })));
  const actual = choices.filter(o => o.value && o.value !== 'clear');
  const expected = await all("SELECT id FROM users WHERE role='admin' AND status='active' AND id<>? ORDER BY id", [users.creator]);
  assert.deepEqual(actual.map(o => Number(o.value)).sort((a,b) => a-b), expected.map(u => u.id), `[${mode}] 候选恰为在用管理员且不含建单人`);
  assert.equal(actual.some(o => o.disabled || o.selected), false, `[${mode}] 有效候选可选且无默认人选`);
  assert.equal(await select.inputValue(), '', `[${mode}] 不默认选人或清空`);
  if (mode === '建单') {
    assert.equal(choices.find(o => o.selected)?.label, '建单人验收', '[建单] 默认留空');
    assert.equal(choices.find(o => o.value === String(users.old))?.label, names.old, '[建单] 特殊字符按姓名显示');
  } else {
    assert.equal(choices.find(o => o.value === 'clear')?.label, '清空（由建单人验收）', '[改派] 明确提供清空选项');
    assert.equal(await confirm().isDisabled(), true, `[${mode}] 主动选择前禁止提交`);
    assert.equal(await page.locator('#siMBody .si-accept-placeholder').isVisible(), true, `[${mode}] 未选择时显示占位提示`);
    if (current === 'other') {
      assert.equal(actual.find(o => o.value === String(users.other))?.label, names.other + '（我）', '[改派] 其他管理员可以选择自己');
    }
  }
  pass(`[${mode}] 核对候选和默认值`);
}

// 只延迟真实响应，不改请求及数据。等检查结束后再放行，用于复现迟到候选和在途重复提交。
async function holdResponse(url, action, check) {
  let release, arrived, fail;
  const gate = new Promise(resolve => { release = resolve; });
  const reached = new Promise((resolve, reject) => { arrived = resolve; fail = reject; });
  await page.route(url, async route => {
    try {
      const response = await route.fetch({ timeout: 10000 });
      arrived(response);
      await gate;
      await route.fulfill({ response });
    } catch (e) { fail(e); }
  }, { times:1 });
  const timer = setTimeout(() => fail(new Error(`未发出 ${url}`)), 12000);
  try {
    const [response] = await Promise.all([reached, action()]);
    assert.equal(response.status(), 200, `[时序] ${url} 收到真实成功响应`);
    await check();
  } finally {
    clearTimeout(timer);
    release();
  }
}

const newButton = () => page.getByRole('button', { name:'+ 新建迭代单', exact:true });
async function staleCandidate() {
  // 仅保留第一次点击的返回 Promise，用于等迟到响应被页面实际处理完，不替换候选或回调结果。
  await page.evaluate(() => {
    const open = window.siOpenCreate;
    window.siOpenCreate = function () {
      window.siOpenCreate = open;
      return (window.__aaFirstOpen = open());
    };
  });
  await holdResponse('**/api/users/active', () => newButton().click(), async () => {
    assert.equal(await page.locator(selector).isDisabled(), true, '[时序] 建单候选未到前禁止选人');
    await cancel();
    await run("UPDATE users SET status='disabled' WHERE id=?", [users.stale]);
    await newButton().click();
    await options('建单');
    await page.locator(selector).selectOption(String(users.old));
  });
  await page.evaluate(() => window.__aaFirstOpen);
  assert.equal(await page.locator(selector).inputValue(), String(users.old), '[时序] 迟到响应不覆盖新选择');
  assert.equal(await page.locator(`${selector} option[value="${users.stale}"]`).count(), 0, '[时序] 迟到响应不重新加入停用账号');
  await cancel();
  pass('[时序] 关闭并重开后旧候选不污染新弹窗');
}

function watchPost(path) {
  return page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === path);
}

async function rendered(id, count, label) {
  try {
    await page.waitForFunction(({ id, count }) =>
      !document.querySelector('#siModalOverlay.open') && document.querySelector('#siDrawer.open #siDActions') &&
      siDetail?.issue?.id === id && siCurTimeline.filter(e => e.action_code === 'set_accept_assignee').length === count,
      { id, count });
  } catch {
    assert.fail(`${label} 成功后详情和时间线应自动刷新`);
  }
}

async function create(key) {
  await newButton().click();
  await options('建单');
  const title = `${tag}-${key || 'empty'}`;
  await page.locator('#f_title').fill(title);
  await page.locator('#f_description').fill('指定验收人浏览器测试');
  await page.locator('#f_type').selectOption('bug');
  await page.locator('#f_system_name').selectOption('BMS');
  await page.locator('#f_source').selectOption('内部');
  await page.locator('#f_intake_liaison_id').selectOption(String(users.liaison));
  if (key) await page.locator(selector).selectOption(String(users[key]));
  const [res] = await Promise.all([watchPost('/api/sys-issues'), confirm().click()]);
  const payload = res.request().postDataJSON();
  assert.equal(payload.accept_assignee_id ?? null, key ? users[key] : null, '[建单] 提交数字编号，留空时不指定');
  assert.equal(res.status(), 201, '[建单] 服务端接受表单');
  const { id } = await res.json();
  await rendered(id, key ? 1 : 0, '[建单]');
  await expectDetail(id, key);
  await expectList(id, null);
  await expectHistory(id, key ? [[`验收人：建单人验收 → ${names[key]}`, 'creator']] : []);
  await closeDrawer();
  return id;
}

async function openAssign(key, actor, invalid = false) {
  await page.locator('#siAcceptAssigneeOpen').click();
  assert.equal(await page.locator('#siMHead').innerText(), '指定验收人', '[改派] 标题');
  const current = page.locator('#siModalOverlay.open #siAcceptAssigneeCurrent');
  const label = invalid ? `原指定人：${names[key]}（已失效）` : `当前验收人：${key ? names[key] : '建单人验收'}`;
  assert.equal(await current.innerText(), label, '[改派] 当前人或原指定人提示');
  assert.equal(await current.evaluate(el => el.classList.contains('si-accept-invalid')), invalid, '[改派] 失效原人警示');
  await options(invalid ? '失效改派' : '正常改派', actor);
}

async function change(id, from, to, actor, invalid = false) {
  const path = `/api/sys-issues/${id}/accept-assignee`;
  const before = await history(id);
  await openAssign(from, actor, invalid);
  await page.locator(selector).selectOption(to ? String(users[to]) : 'clear');
  assert.equal(await confirm().isEnabled(), true, '[改派] 主动选择后可提交');
  assert.equal(await page.locator('#siMBody .si-accept-placeholder').isVisible(), false, '[改派] 主动选择后占位提示不遮住已选值');
  const [res] = await Promise.all([
    watchPost(path),
    holdResponse(`**${path}`, () => confirm().click(), async () => {
      assert.equal(await confirm().isDisabled(), true, '[时序] 改派提交期间禁止重复确定');
      assert.equal(await page.locator(selector).isDisabled(), true, '[时序] 改派提交期间禁止换人');
      assert.equal(await page.locator('#siMBody .si-accept-placeholder').isVisible(), false, '[时序] 提交期间占位提示不遮住已选值');
      assert.equal(await page.locator('.si-accept-name').innerText(), (from ? names[from] : '建单人验收') +
        (invalid ? '（原指定人已失效）' : ''), '[时序] 收到回包前详情保留旧值');
    }),
  ]);
  assert.deepEqual(res.request().postDataJSON(), { accept_assignee_id: to ? users[to] : null }, '[改派] 显式清空传 null，其他传数字');
  assert.equal((await res.json()).changed, true, '[改派] 服务端确认已变更');
  await rendered(id, before.length + 1, '[改派]');
  await expectDetail(id, to);
  events.push([`验收人：${from ? names[from] : '建单人验收'} → ${to ? names[to] : '建单人验收'}`, actor]);
  await expectHistory(id, events);
}

// #303 C5：用同一浏览器上下文模拟 #220 只允许平台账号读用户管理列表。
// 对照页单独确认拦截生效，业务页的 HTTP 错误和控制台错误仍全部检查。
async function withRestrictedUsers(label, action) {
  const ctx = page.context();
  const deny = route => route.fulfill({ status: 403, json: { error: '仅平台管理员可访问用户管理' } });
  await ctx.route('**/api/users', deny);
  try {
    const probe = await ctx.newPage();
    try {
      const blocked = await probe.goto(base + '/api/users');
      assert.equal(blocked.status(), 403, `[${label}] 用户管理接口已限制为 403`);
    } finally {
      await probe.close();
    }
    // 同时观察新旧地址，若又依赖旧接口，直接指出错误来源，不等下拉加载超时。
    const loaded = page.waitForResponse(r => r.request().method() === 'GET'
      && ['/api/users', '/api/users/active'].includes(new URL(r.url()).pathname)).then(r => {
      assert.equal(new URL(r.url()).pathname, '/api/users/active', `[${label}] 验收人候选必须取在用账号接口`);
      assert.equal(r.status(), 200, `[${label}] 在用账号接口应返回 200`);
    });
    const [, result] = await Promise.all([loaded, action()]); // action 含 options() 的候选与实例库逐项比对
    pass(`[${label}] 用户管理接口 403 时仍能加载完整验收人候选`);
    return result;
  } finally {
    await ctx.unroute('**/api/users', deny);
  }
}

// C6：页面配置加载失败（只读模式）时，指定验收人不依赖状态流转配置，按钮仍在操作栏（与挪动前一致）。
async function readOnlyMode(id) {
  const probe = await page.context().newPage();
  try {
    await probe.route('**/*', route => new URL(route.request().url()).origin === base ? route.fallback() : route.abort());
    await probe.route('**/api/sys-issues/meta', route => route.fulfill({ status: 500, json: { error: '模拟配置加载失败' } }));
    await probe.goto(`${base}/Sys_Iteration.html?issue=${id}`);
    await probe.waitForFunction(n => META_OK === false && siDetail?.issue?.id === n && document.querySelector('#siDrawer.open #siDActions'), id);
    const bar = probe.locator('#siDrawer.open #siDActions');
    assert.match(await bar.innerText(), /只读模式/, '[只读] 操作栏处于只读模式');
    assert.equal(await bar.locator('#siAcceptAssigneeOpen').count(), 1, '[只读] 配置加载失败时仍可指定验收人');
    assert.equal(await probe.locator('#siDrawer.open .si-accept-detail button').count(), 0, '[只读] 验收人一格不放按钮');
    // codex 678 号 L-3：按钮可见可用，点开后候选加载成功，再取消，不提交。
    const btn = bar.locator('#siAcceptAssigneeOpen');
    assert.equal(await btn.isVisible() && await btn.isEnabled(), true, '[只读] 按钮可见且可用');
    await btn.click();
    const modal = probe.locator('#siModalOverlay.open');
    await modal.locator('#f_accept_assignee_id:enabled').waitFor();
    const values = await modal.locator('#f_accept_assignee_id option').evaluateAll(os => os.map(o => o.value).filter(v => v && v !== 'clear'));
    assert.ok(values.length > 0, '[只读] 弹窗候选已加载');
    await modal.getByRole('button', { name: '取消', exact: true }).click();
    await modal.waitFor({ state: 'detached' });
  } finally {
    await probe.close();
  }
  pass('[只读] 配置加载失败时指定验收人仍在操作栏');
}

// codex 678 号 L-2：应急上线（管理员 + 待上线 + 未挂上线单）也是状态动作，指定验收人必须紧挨在它后面。
// 只在实例库把一张已不再使用的空验收单改成待上线，看按钮次序，不走流转。
async function hotfixOrder(id) {
  await run("UPDATE sys_issues SET status='待上线', release_id=NULL WHERE id=?", [id]);
  await page.reload();
  await row(id).waitFor();
  await openDrawer(id);
  const bar = await page.$$eval('#siDrawer.open #siDActions button', bs => bs.map(b => (b.getAttribute('onclick') || '').slice(0, 30)));
  const i = bar.indexOf('siOpenAcceptAssignee()');
  assert.ok(i > 0 && bar[i - 1].startsWith('siModalHotfix('), `[详情] 改派按钮紧跟应急上线之后（${JSON.stringify(bar)}）`);
  await closeDrawer();
  pass('[详情] 待上线单：应急上线之后紧跟指定验收人');
}

async function scenario() {
  await login('creator');
  await staleCandidate();
  const empty = await create(null);
  const id = await withRestrictedUsers('建单', () => create('old'));
  events.push([`验收人：建单人验收 → ${names.old}`, 'creator']);
  await prepareVerification(id);
  await readOnlyMode(id);

  await login('dev');
  await openDrawer(id);
  await expectDetail(id, 'old', { member:true });
  await closeDrawer();

  await login('other');
  await expectPending(0);
  await expectList(id, 'old');
  await openDrawer(id);
  await expectDetail(id, 'old');
  await withRestrictedUsers('改派', () => openAssign('old', 'other'));
  await page.locator(selector).selectOption('clear');
  await cancel();
  await expectDetail(id, 'old');
  await expectHistory(id, events);
  await change(id, 'old', 'other', 'other');
  await expectList(id, 'other');
  await expectPending(1, '验收归档');
  await closeDrawer();

  await pending().click();
  assert.equal(await row(id).isVisible(), true, '[筛选] 接手后本单在我的待办');
  assert.equal(await row(empty).count(), 0, '[筛选] 其他单不应入选');
  await openDrawer(id);
  await change(id, 'other', null, 'other');
  await expectPending(0, null, true);
  assert.equal(await row(id).count(), 0, '[筛选] 清空后本单立即离开接手人的待办');
  await closeDrawer();
  await page.locator('#siStatsRow .u-stat-card:has(.u-stat-label:text-is("全部"))').click();
  await expectList(id, null);
  await openDrawer(id);
  await change(id, null, 'old', 'other');
  await expectList(id, 'old');
  await closeDrawer();

  // 只对读取回包模拟旧版缺字段和未知状态，实际数据不动。列表和详情都不应回退成未指定。
  for (const value of [undefined, 'unexpected']) {
    const mask = async route => {
      const response = await route.fetch();
      const data = await response.json();
      const target = data.issue || data.items.find(it => it.id === id);
      target.accept_assignee_state = value;
      await route.fulfill({ response, json:data });
    };
    const reads = url => url.pathname === '/api/sys-issues' || url.pathname === `/api/sys-issues/${id}`;
    await page.route(reads, mask);
    await page.reload();
    await row(id).waitFor();
    await expectList(id, null);
    await openDrawer(id);
    const states = await page.evaluate(n => [siList.find(it => it.id === n), siDetail.issue].map(it => it.accept_assignee_state), id);
    assert.deepEqual(states, [value, value], '[未知] 列表、详情均已收到模拟状态');
    assert.equal(await page.locator('#siDrawer .si-accept-detail, #siAcceptAssigneeOpen').count(), 0, '[未知] 隐藏验收人及改派入口');
    await closeDrawer();
    await page.unroute(reads, mask);
    pass(value === undefined ? '[未知] 旧版缺字段' : '[未知] 非法状态');
  }
  // 指定后改名并停用，界面应当显示当时的姓名，且不能把这位管理员再放进候选。
  await run("UPDATE users SET status='disabled', display_name='停用后的新名字' WHERE id=?", [users.old]);
  await login('creator');
  await expectList(id, 'old', true);
  await expectPending(1, '重新指派验收人');
  await openDrawer(id);
  await expectDetail(id, 'old', { invalid:true });
  await change(id, 'old', 'other', 'creator', true);
  await expectPending(0);
  await expectList(id, 'other');
  await closeDrawer();

  // 归档后再停用新验收人，终态只显示历史快照，重开另记一条清空。
  await post(id, 'accept', {});
  await post(id, 'close', { archive_origin_code:'system_defect' });
  await run("UPDATE users SET status='disabled' WHERE id=?", [users.other]);
  await login('creator');
  await expectList(id, null);
  await expectPending(0);
  await openDrawer(id);
  await expectDetail(id, 'other', { terminal:true });
  await page.locator(`#siDActions button[onclick="siDoAction('reopen')"]`).click();
  await page.locator('#f_reason').fill('复现验收问题');
  const [res] = await Promise.all([watchPost(`/api/sys-issues/${id}/reopen`), confirm().click()]);
  assert.equal(res.status(), 200, '[重开] 确认成功');
  events.push(['重开，验收人清空', 'creator']);
  await rendered(id, events.length, '[重开]');
  await expectDetail(id, null);
  await expectHistory(id, events);
  await expectList(id, null);
  await closeDrawer();
  await hotfixOrder(empty);
  assert.deepEqual(errors, [], '[收尾] 页面、控制台和网络无错误');
  pass('[收尾] 页面、控制台和网络无错误');
}

(async () => {
  await testEnv.ready();
  let code = 0;
  try {
    await setup();
    await scenario();
    // 防空转：至少一次在有状态动作按钮的详情上核过按钮次序。
    assert.ok(actionOrderChecked > 0, '[详情] 按钮次序至少在一张有状态动作的单上核对过');
    pass(`[详情] 按钮次序核对 ${actionOrderChecked} 次`);
  } catch (e) {
    console.error(`[失败] ${e.message}\n${e.stack}`);
    code = 1;
  }
  if (browser) await browser.close();
  if (db) {
    try { await cleanup(); }
    finally { await new Promise((resolve, reject) => db.close(e => e ? reject(e) : resolve())); }
  }
  await testEnv.teardown();
  if (code === 0) console.log(`[全部通过] ${passed}/${passed} 项，指定验收人 B 组浏览器，夹具已清理`);
  testEnv.finish(code);
})().catch(async e => {
  console.error(e.stack || e);
  try { await testEnv.teardown(); } catch (err) { console.error(err.message); }
  process.exit(1);
});

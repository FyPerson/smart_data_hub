/**
 * 历史台账归档 · 源文件下载接口 e2e（2026-12-11 重写）
 *
 * 背景：用户 2026-12-11 定，历史台账归档页 Legacy_Archive.html 与列表 / 行详情 / 图片四个只读端点删除，
 *   库表与已导入数据保留；只留 GET /api/legacy-archive/source-file（下载当前 active 批次的原始 xlsx），
 *   入口移到「系统迭代」页「管理」菜单，登录用户都能下载（不再限 admin）。
 *   原脚本（A3，导入 8232 行批次测四端点 + 权限矩阵）随之改写：不再跑导入脚本，直接往实例库写一条 active 批次、
 *   往实例 uploads 放一个小源文件，只测这一个端点和「四端点已不存在」。
 *
 * 运行：node scripts/verify-legacy-archive-api.js
 *   经 scripts/lib/test-env.js 自起临时隔离实例（或核对 TEST_* 变量组）；被测库 = 实例库，uploads 根 = <实例数据根>/uploads。
 *   不复制真实 uploads（不声明 resources），源文件由本脚本在实例数据根下自建、结束时删除。
 *   实例库若已有 active 批次（变量组形态下实例可能有数据），先改 retired 让出唯一的 active 位，结束时恢复并重读核对。
 *
 * 覆盖：
 *   同日追加 HRD 测试情况历史记录下载 GET /api/legacy-archive/hrd-test-history（文件随代码进 git：wbs-server/downloads/legacy-archive/），见组6。
 *
 *   组0 静态：路由文件只剩 2 条注册行（source-file、hrd-test-history）；source-file 中间件 authenticateToken → requireLegacyArchiveSchemaReady、
 *        不含 requireAdmin；hrd-test-history 只挂 authenticateToken；Legacy_Archive.html 已删；app.js 不再有该页入口；
 *        Sys_Iteration.html 「管理」菜单两个下载项都挂在 if (currentUser) 下，经共用下载函数请求各自端点
 *   组1 鉴权：未登录 401；停用账号 403；普通用户 / 查看者 / admin 都 200
 *   组2 内容：字节 sha256 与磁盘文件一致；Content-Disposition 为 attachment 且带 RFC 5987 中文名；Content-Type 为 xlsx；
 *        Content-Length 与文件大小一致；X-Source-SHA256 为库内值
 *   组6 HRD：未登录 401；停用账号 403；普通用户 200 且字节与仓库文件一致；查看者 / admin 200；附件头中文原名、类型、长度；
 *        带 Range 仍回 200 整份
 *   组2b 浏览器：普通用户在系统迭代页「管理」菜单看得到两个下载项，点击后各拿到中文原名文件且内容一致
 *   组3 已删端点：datasets / rows 分页 / 行详情 / 图片四个地址 admin 请求均 404，且响应体是平台「未匹配接口」兜底（区分于查无数据）
 *   组4 直连：/uploads/legacy-archive/source/<文件> 直连 403 DIRECT_ACCESS_FORBIDDEN（admin 令牌也拦）
 *   组5 失败分支：源文件缺失 404 SOURCE_FILE_NOT_FOUND；库内文件名含路径成分 403 ILLEGAL_FILE_PATH；
 *        源文件目录被换成目录联接 403 ILLEGAL_FILE_PATH（真实路径锚定）；批次 retire 后 404 LEGACY_ARCHIVE_BATCH_NOT_FOUND
 *   收尾：删本次批次行、本次建出的源文件、测试账号，恢复原 active 批次；清理结果计入断言
 *   验收批（test-acceptance-batch.json）登记为 exclusive：本脚本改实例库批次状态、改名源文件目录，不与别的脚本共用实例
 *   独占前提（用户 2026-12-11 裁定登记接受，codex 18R2 M2）：自起入口每次都是新实例；变量组入口（TEST_* 由批跑器或调用方给出）
 *   的「本次运行独占该实例」由调用方保证，本脚本不另做证明——手动让两次运行同时指向同一个存活实例不在支持范围内。
 *   框架层面为独占实例发运行标识另立待办（PROJECT_STATUS）。
 */
'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const sqlite3 = require('sqlite3');
const { chromium } = require('playwright');
const testEnv = require('./lib/test-env');
const { openSysHeadMenu, sysHeadMenuItemLocator } = require('./_sys-head-menu-helper');

const ADMIN_ID = 1;
const HRD_NAME = 'HRD测试情况历史记录_截止261210.xlsx';   // 随代码进 git：wbs-server/downloads/legacy-archive/
// 以下两个在入口 ready() 之后赋值（模块顶层只放声明，见隔离守卫 R6）
let SUFFIX = null;
let SOURCE_NAME = null;   // 含中文、空格与括号：钉住 RFC 5987 编码（括号需补百分号编码）

let ROOT = null, BASE = null, DB_FILE = null, DATA_DIR = null, UPLOADS_ROOT = null;

let pass = 0, fail = 0, cleanupFailures = 0;
const results = [];
function check(name, cond, detail) {
  if (cond) { pass++; results.push(`  ✅ ${name}`); }
  else { fail++; results.push(`  ❌ ${name}${detail ? ' · ' + detail : ''}`); }
}

function openDb() {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(DB_FILE, sqlite3.OPEN_READWRITE, (oe) => (oe ? reject(oe) : resolve(db)));
  });
}
async function dbGet(sql, params) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    db.get(sql, params || [], (err, row) => { db.close((ce) => { const e = err || ce; e ? reject(e) : resolve(row); }); });
  });
}
async function dbAll(sql, params) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    db.all(sql, params || [], (err, rows) => { db.close((ce) => { const e = err || ce; e ? reject(e) : resolve(rows); }); });
  });
}
// 同一连接、同一写事务里执行 fn(q)；fn 抛错整体回滚（q.run / q.get 走同一连接）
async function dbTxn(fn) {
  const db = await openDb();
  const q = {
    run: (sql, params) => new Promise((resolve, reject) => db.run(sql, params || [], function (err) { if (err) reject(err); else resolve({ changes: this.changes, lastID: this.lastID }); })),
    get: (sql, params) => new Promise((resolve, reject) => db.get(sql, params || [], (err, row) => (err ? reject(err) : resolve(row)))),
  };
  try {
    await q.run('BEGIN IMMEDIATE');
    try {
      const out = await fn(q);
      await q.run('COMMIT');
      return out;
    } catch (e) {
      try { await q.run('ROLLBACK'); } catch (_) { /* 已在报错路径 */ }
      throw e;
    }
  } finally {
    await new Promise((resolve) => db.close(() => resolve()));
  }
}
// 删本脚本建的测试批次并恢复它记录的原批次，同一事务（codex 18R2 M1）：
//   原批次号从测试批次自己的 manifest 在事务内读，并校验（codex 19 M1）：manifest 须能解析、显式带 retiredOriginalId，
//   值只能是 null 或不等于测试批次自身的正整数；不合格 → 回滚，保留测试批次作恢复记录。
//   原批次号为 null（建测试批次时实例没有活动批次）→ 只删；
//   原批次已是 active → 只删；原批次是 retired 且此刻没有别的 active → 恢复后删；
//   其余（原批次不存在、另有别的 active 批次）→ 回滚并报冲突，保留测试批次作恢复记录。
async function removeTestBatchAndRestore(testBatchId) {
  return dbTxn(async (q) => {
    const t = await q.get(`SELECT manifest FROM legacy_archive_batches WHERE id = ? AND script_version = 'verify-legacy-archive-api'`, [testBatchId]);
    if (!t) throw new Error(`测试批次 ${testBatchId} 不存在或不是本脚本建的，回滚`);
    let mf;
    try { mf = JSON.parse(t.manifest); } catch (e) { throw new Error(`测试批次 ${testBatchId} 的 manifest 解析失败（${e.message}），保留作恢复记录`); }
    if (!mf || typeof mf !== 'object' || Array.isArray(mf) || !Object.prototype.hasOwnProperty.call(mf, 'retiredOriginalId')) {
      throw new Error(`测试批次 ${testBatchId} 的 manifest 缺 retiredOriginalId，保留作恢复记录`);
    }
    const originalId = mf.retiredOriginalId;
    if (originalId !== null && !(Number.isInteger(originalId) && originalId > 0 && originalId !== testBatchId)) {
      throw new Error(`测试批次 ${testBatchId} 的 manifest 里 retiredOriginalId 不合格（${JSON.stringify(originalId)}），保留作恢复记录`);
    }
    if (originalId !== null) {
      const o = await q.get('SELECT status FROM legacy_archive_batches WHERE id = ?', [originalId]);
      if (!o) throw new Error(`原批次 ${originalId} 不存在，保留测试批次 ${testBatchId} 作恢复记录`);
      if (o.status !== 'active') {
        const other = await q.get(`SELECT id FROM legacy_archive_batches WHERE status = 'active' AND id <> ?`, [testBatchId]);
        if (other) throw new Error(`另有活动批次 ${other.id}，原批次 ${originalId} 未恢复，保留测试批次 ${testBatchId} 作恢复记录`);
        await q.run(`UPDATE legacy_archive_batches SET status = 'retired' WHERE id = ?`, [testBatchId]);   // 先让出 active 位
        const u = await q.run(`UPDATE legacy_archive_batches SET status = 'active' WHERE id = ? AND status = 'retired'`, [originalId]);
        if (u.changes !== 1) throw new Error(`原批次 ${originalId} 恢复影响 ${u.changes} 行，回滚`);
      }
    }
    const d = await q.run(`DELETE FROM legacy_archive_batches WHERE id = ? AND script_version = 'verify-legacy-archive-api'`, [testBatchId]);
    if (d.changes !== 1) throw new Error(`测试批次 ${testBatchId} 删除影响 ${d.changes} 行，回滚`);
  });
}
async function dbRun(sql, params) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    db.run(sql, params || [], function (err) {
      const out = { lastID: this && this.lastID, changes: this && this.changes };
      db.close((ce) => { const e = err || ce; e ? reject(e) : resolve(out); });
    });
  });
}

// 写入前的硬门：路径必须落在实例数据根之下
function assertUnderDataDir(p, what) {
  const rel = path.relative(path.resolve(DATA_DIR), path.resolve(p));
  if (rel === '' || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw new Error(`${what}（${p}）不在实例数据根（${DATA_DIR}）之下，拒绝写入`);
}

async function get(urlPath, token) {
  const r = await fetch(`${BASE}${urlPath}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const buf = Buffer.from(await r.arrayBuffer());
  let body = null;
  try { body = JSON.parse(buf.toString('utf8')); } catch (_) { body = null; }
  return { status: r.status, headers: r.headers, buf, body };
}

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const rfc5987 = (s) => encodeURIComponent(s).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

async function main() {
  const SRC = '/api/legacy-archive/source-file';
  const sourceDir = path.join(UPLOADS_ROOT, 'legacy-archive', 'source');
  const sourcePath = path.join(sourceDir, SOURCE_NAME);
  const movedPath = sourcePath + '.moved';
  const userIds = [];
  let batchId = null;
  let originalActiveId = null;
  let createdSourceDir = false;
  let createdSourceFile = false;
  let sourceDirUnsafe = false;   // source 路径可能仍是联接：收尾不再经它删文件

  try {
    // ===== 组0：静态 =====
    const routerSrc = fs.readFileSync(path.join(ROOT, 'routes', 'legacy-archive', 'index.js'), 'utf8').replace(/\r\n/g, '\n');
    const regLines = routerSrc.split('\n').filter((l) => /router\.(get|post|put|patch|delete|use|all)\(/.test(l));
    const srcLine = regLines.find((l) => l.includes("router.get('/legacy-archive/source-file'")) || '';
    const hrdLine = regLines.find((l) => l.includes("router.get('/legacy-archive/hrd-test-history'")) || '';
    const posAuth = srcLine.indexOf('authenticateToken'), posSchema = srcLine.indexOf('requireLegacyArchiveSchemaReady');
    check('静态：路由文件只剩 2 条注册行：GET /legacy-archive/source-file 与 GET /legacy-archive/hrd-test-history',
      regLines.length === 2 && !!srcLine && !!hrdLine, JSON.stringify(regLines.map((l) => l.trim())));
    check('静态：源文件端点中间件为 authenticateToken → requireLegacyArchiveSchemaReady，不含 requireAdmin',
      posAuth >= 0 && posSchema > posAuth && !srcLine.includes('requireAdmin'), srcLine.trim());
    check('静态：HRD 端点只挂 authenticateToken（不挂 requireAdmin、不挂 schema 就绪闸门：文件与库无关）',
      /router\.get\('\/legacy-archive\/hrd-test-history', authenticateToken, \(req, res\) => \{/.test(hrdLine), hrdLine.trim());
    const pub = path.join(ROOT, 'public');
    check('静态：Legacy_Archive.html 已删除', !fs.existsSync(path.join(pub, 'Legacy_Archive.html')));
    check('静态：app.js 不再有 Legacy_Archive.html 入口', !fs.readFileSync(path.join(pub, 'assets', 'js', 'app.js'), 'utf8').includes('Legacy_Archive.html'));
    const si = fs.readFileSync(path.join(pub, 'Sys_Iteration.html'), 'utf8').replace(/\r\n/g, '\n');
    const menuItemUnderLoginGuard = (onclick) => {
      const itemIdx = si.indexOf(`onclick="${onclick}"`);
      const guardIdx = si.lastIndexOf('if (currentUser) {', itemIdx);
      const between = guardIdx >= 0 ? si.slice(guardIdx, itemIdx) : '';
      return { ok: itemIdx > 0 && guardIdx > 0 && !between.includes('}') && /class="u-head-menu-item"/.test(si.slice(itemIdx - 200, itemIdx)), detail: `item=${itemIdx} guard=${guardIdx}` };
    };
    const mBms = menuItemUnderLoginGuard('siDownloadLegacyLedger()');
    check('静态：系统迭代页「管理」菜单的 BMS 3.0 下载项挂在 if (currentUser) 下（登录即可见，与后端门槛一致）', mBms.ok, mBms.detail);
    const mHrd = menuItemUnderLoginGuard('siDownloadHrdTestHistory()');
    check('静态：系统迭代页「管理」菜单的 HRD 下载项挂在 if (currentUser) 下', mHrd.ok, mHrd.detail);
    const fnBms = si.indexOf('function siDownloadLegacyLedger()');
    const fnShared = si.indexOf('async function siDownloadArchiveFile(key, apiUrl, waitingText, fallbackName)');
    check('静态：BMS 3.0 下载函数经共用下载函数请求 /api/legacy-archive/source-file，共用函数用 authFetch(apiUrl)',
      fnBms > 0 && si.slice(fnBms, fnBms + 300).includes("siDownloadArchiveFile('bms', '/api/legacy-archive/source-file'")
        && fnShared > 0 && si.slice(fnShared, fnShared + 600).includes('authFetch(apiUrl)'), `fn=${fnBms} shared=${fnShared}`);
    const fnHrd = si.indexOf('function siDownloadHrdTestHistory()');
    check('静态：HRD 下载函数经共用下载函数请求 /api/legacy-archive/hrd-test-history',
      fnHrd > 0 && si.slice(fnHrd, fnHrd + 300).includes("siDownloadArchiveFile('hrd', '/api/legacy-archive/hrd-test-history'"), `fn=${fnHrd}`);

    // ===== 就绪 =====
    let readyDetail = null, moduleReady = false;
    try {
      const hb = await (await fetch(`${BASE}/api/health/ready`)).json();
      moduleReady = !!(hb && hb.modules && hb.modules.legacy_archive && hb.modules.legacy_archive.ready === true);
      readyDetail = JSON.stringify(hb && hb.modules && hb.modules.legacy_archive);
    } catch (e) { readyDetail = e.message; }
    check('实例就绪：/api/health/ready 里 legacy_archive 模块 ready', moduleReady, readyDetail);
    if (!moduleReady) throw new Error('legacy_archive 模块未就绪');

    // ===== 前置：账号、批次、源文件 =====
    const mk = async (key, role, status) => {
      const r = await dbRun('INSERT INTO users (username, password, display_name, role, status) VALUES (?,?,?,?,?)', [`lav_${key}_${SUFFIX}`, 'x', `历史台账测试${key}`, role, status]);
      userIds.push(r.lastID);
      return r.lastID;
    };
    const uUser = await mk('u', 'user', 'active');
    const uViewer = await mk('v', 'viewer', 'active');
    const uOff = await mk('x', 'user', 'disabled');
    const tok = { admin: await testEnv.signToken(ADMIN_ID), user: await testEnv.signToken(uUser), viewer: await testEnv.signToken(uViewer), off: await testEnv.signToken(uOff) };

    // 上次运行被强杀的残局（纵深防御：受支持的两种入口每次都是新实例，走不到这里；只防手动拿 TEST_* 反复指向同一个存活实例）：
    //   本脚本建的批次（script_version 标识）还在 → 同一事务里删掉它，并按它 manifest 记的原批次号恢复原批次（仅当此刻没有 active 批次）。
    //   manifest 不合格或恢复冲突时抛错停止运行，测试批次保留、现场待人工核对（codex 18R HIGH、预筛 LOW-1、codex 19 M1）
    const leftovers = await dbAll(`SELECT id FROM legacy_archive_batches WHERE script_version = 'verify-legacy-archive-api'`);
    for (const lo of leftovers) {
      await removeTestBatchAndRestore(lo.id);
      console.log(`已清理上次残留的测试批次 ${lo.id}`);
    }
    const orig = await dbGet(`SELECT id FROM legacy_archive_batches WHERE status = 'active'`);
    originalActiveId = orig ? orig.id : null;

    const content = Buffer.concat([Buffer.from('PK\u0003\u0004'), crypto.randomBytes(64 * 1024)]);
    const contentSha = sha256(content);
    assertUnderDataDir(sourcePath, '测试源文件');
    if (!fs.existsSync(sourceDir)) { fs.mkdirSync(sourceDir, { recursive: true }); createdSourceDir = true; }
    fs.writeFileSync(sourcePath, content, { flag: 'wx' });   // wx：同名已存在即抛错，不覆盖别人的文件
    createdSourceFile = true;                                  // 只有本次确实建出的文件，收尾才删（codex la16 M3）
    // 顺序（预筛 LOW-1）：先以 retired 插入带原批次号的测试批次 → 再退役原批次 → 再激活测试批次。
    //   任一步之间被强杀，下次开跑都能凭测试批次的 manifest 找回原批次
    const ins = await dbRun(`INSERT INTO legacy_archive_batches (source_file, source_sha256, manifest, report, script_version, status) VALUES (?, ?, ?, NULL, 'verify-legacy-archive-api', 'retired')`, [SOURCE_NAME, contentSha, JSON.stringify({ retiredOriginalId: originalActiveId })]);
    batchId = ins.lastID;
    if (originalActiveId) await dbRun(`UPDATE legacy_archive_batches SET status = 'retired' WHERE id = ?`, [originalActiveId]);
    await dbRun(`UPDATE legacy_archive_batches SET status = 'active' WHERE id = ?`, [batchId]);

    // ===== 组1：鉴权 =====
    check('未登录 → 401', (await get(SRC)).status === 401);
    const off = await get(SRC, tok.off);
    check('停用账号 → 403（平台登录校验拒停用账号）', off.status === 403, `status=${off.status} body=${JSON.stringify(off.body)}`);
    const rUser = await get(SRC, tok.user);
    check('普通用户（非 admin）→ 200', rUser.status === 200, `status=${rUser.status} body=${JSON.stringify(rUser.body)}`);
    check('查看者 → 200', (await get(SRC, tok.viewer)).status === 200);
    const rAdmin = await get(SRC, tok.admin);
    check('admin → 200', rAdmin.status === 200);

    // ===== 组2：内容 =====
    check('下载字节 sha256 与磁盘文件一致（普通用户、admin 两次都核）', sha256(rUser.buf) === contentSha && sha256(rAdmin.buf) === contentSha, `user=${sha256(rUser.buf).slice(0, 12)} want=${contentSha.slice(0, 12)}`);
    const dispo = rUser.headers.get('content-disposition') || '';
    check('Content-Disposition 为 attachment 且带 RFC 5987 中文原名（括号已补编码）',
      dispo.startsWith('attachment;') && dispo.includes(`filename*=UTF-8''${rfc5987(SOURCE_NAME)}`), dispo);
    check('Content-Type 为 xlsx', (rUser.headers.get('content-type') || '').includes('spreadsheetml'), rUser.headers.get('content-type'));
    check('Content-Length 与文件大小一致、X-Source-SHA256 为库内值',
      rUser.headers.get('content-length') === String(content.length) && rUser.headers.get('x-source-sha256') === contentSha,
      `len=${rUser.headers.get('content-length')} sha=${rUser.headers.get('x-source-sha256')}`);

    // ===== 组6：HRD 测试情况历史记录下载（2026-12-11 增；文件随代码进 git，与批次和 uploads 无关）=====
    //   放在组2b 之前：浏览器组要用到这里算出的仓库文件 sha256
    const HRD = '/api/legacy-archive/hrd-test-history';
    const hrdDisk = fs.readFileSync(path.join(ROOT, 'downloads', 'legacy-archive', HRD_NAME));
    const hrdSha = sha256(hrdDisk);
    check('HRD：未登录 → 401', (await get(HRD)).status === 401);
    const hOff = await get(HRD, tok.off);
    check('HRD：停用账号 → 403 且为「账号已被禁用」', hOff.status === 403 && !!hOff.body && hOff.body.error === '账号已被禁用', `status=${hOff.status} body=${JSON.stringify(hOff.body)}`);
    const hUser = await get(HRD, tok.user);
    check('HRD：普通用户 → 200，字节 sha256 与仓库文件一致', hUser.status === 200 && sha256(hUser.buf) === hrdSha, `status=${hUser.status} sha=${sha256(hUser.buf).slice(0, 12)} want=${hrdSha.slice(0, 12)}`);
    const hViewer = await get(HRD, tok.viewer), hAdmin = await get(HRD, tok.admin);
    check('HRD：查看者、admin → 200', hViewer.status === 200 && hAdmin.status === 200, `viewer=${hViewer.status} admin=${hAdmin.status}`);
    const hDispo = hUser.headers.get('content-disposition') || '';
    check('HRD：附件头为 RFC 5987 中文原名、类型 xlsx、长度与文件一致',
      hDispo.startsWith('attachment;') && hDispo.includes(`filename*=UTF-8''${rfc5987(HRD_NAME)}`)
        && (hUser.headers.get('content-type') || '').includes('spreadsheetml') && hUser.headers.get('content-length') === String(hrdDisk.length),
      `dispo=${hDispo} type=${hUser.headers.get('content-type')} len=${hUser.headers.get('content-length')}`);
    const hRange = await fetch(`${BASE}${HRD}`, { headers: { Authorization: `Bearer ${tok.user}`, Range: 'bytes=0-9' } });
    const hRangeBuf = Buffer.from(await hRange.arrayBuffer());
    check('HRD：带 Range 请求仍回 200 整份，不回区间响应', hRange.status === 200 && sha256(hRangeBuf) === hrdSha && !hRange.headers.get('content-range'),
      `status=${hRange.status} len=${hRangeBuf.length} range=${hRange.headers.get('content-range')}`);

    // ===== 组2b：浏览器层（2026-12-11 故障记录下载函数变量遮蔽缺陷的教训：接口全绿也拦不住前端下载函数坏掉，这里真点一次）=====
    //   普通用户打开系统迭代页 →「管理」菜单里有「历史台账（BMS 3.0）」→ 点击后浏览器拿到中文原名文件且大小一致
    {
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
        page.on('dialog', (d) => d.accept());
        await page.goto(`${BASE}/login.html`);
        await page.evaluate((t) => { localStorage.setItem('token', t); }, tok.user);
        await page.goto(`${BASE}/Sys_Iteration.html`);
        await page.waitForSelector('.u-head-menu-trigger', { state: 'visible', timeout: 20000 });
        await openSysHeadMenu(page);
        const item = sysHeadMenuItemLocator(page, '历史台账（BMS 3.0）');
        check('浏览器：普通用户在系统迭代页「管理」菜单看得到「历史台账（BMS 3.0）」', (await item.count()) === 1 && await item.isVisible());
        // 等不到下载事件（下载函数抛错被吞成提示框时就是这样）记为本条失败，不中断后面的断言
        let dl = null, dlErr = '';
        try { [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), item.click()]); } catch (e) { dlErr = e.message.split('\n')[0]; }
        const p = dl ? await dl.path() : null;
        const got = p ? fs.readFileSync(p) : null;
        check('浏览器：点菜单项下载到中文原名文件且内容一致', !!dl && dl.suggestedFilename() === SOURCE_NAME && !!got && sha256(got) === contentSha,
          dl ? `实得 ${dl.suggestedFilename()} / ${got ? got.length : -1} 字节，应为 ${SOURCE_NAME} / ${content.length} 字节` : `没有下载事件：${dlErr}`);
        // HRD 测试历史记录：重新打开菜单再点（上一次点击后菜单已收起）
        await openSysHeadMenu(page);
        const hrdItem = sysHeadMenuItemLocator(page, 'HRD 测试历史记录');
        check('浏览器：普通用户在系统迭代页「管理」菜单看得到「HRD 测试历史记录」', (await hrdItem.count()) === 1 && await hrdItem.isVisible());
        let dl2 = null, dl2Err = '';
        try { [dl2] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), hrdItem.click()]); } catch (e) { dl2Err = e.message.split('\n')[0]; }
        const p2 = dl2 ? await dl2.path() : null;
        const sha2 = p2 ? sha256(fs.readFileSync(p2)) : '';
        check('浏览器：点 HRD 菜单项下载到中文原名文件且内容与仓库文件一致', !!dl2 && dl2.suggestedFilename() === HRD_NAME && sha2 === hrdSha,
          dl2 ? `实得 ${dl2.suggestedFilename()} / ${sha2.slice(0, 12)}，应为 ${HRD_NAME} / ${hrdSha.slice(0, 12)}` : `没有下载事件：${dl2Err}`);
      } finally {
        await browser.close();
      }
    }

    // ===== 组3：已删端点 =====
    //   只断 404 分不清「路由已删」与「路由还在但查无数据」（本脚本没造这些数据），
    //   所以钉平台兜底的未匹配响应体：server.js 末尾 /api/ 兜底中间件回 {error:'API endpoint not found', path}（codex la16 L1）
    for (const [label, p] of [['数据集清单', '/api/legacy-archive/datasets'], ['行分页', '/api/legacy-archive/datasets/bug_list/rows'], ['行详情', '/api/legacy-archive/rows/1'], ['图片', `/api/legacy-archive/images/${batchId}/a.png`]]) {
      const r = await get(p, tok.admin);
      check(`已删端点 ${label}（${p}）admin 请求 → 404 且为平台「未匹配接口」响应`,
        r.status === 404 && !!r.body && r.body.error === 'API endpoint not found' && r.body.path === p,
        `status=${r.status} body=${JSON.stringify(r.body)}`);
    }

    // ===== 组4：直连 =====
    const direct = await get(`/uploads/legacy-archive/source/${encodeURIComponent(SOURCE_NAME)}`, tok.admin);
    check('/uploads/legacy-archive/source 直连 → 403 DIRECT_ACCESS_FORBIDDEN（admin 令牌也拦）',
      direct.status === 403 && direct.body && direct.body.code === 'DIRECT_ACCESS_FORBIDDEN', `status=${direct.status} body=${JSON.stringify(direct.body)}`);

    // ===== 组5：失败分支 =====
    fs.renameSync(sourcePath, movedPath);
    let miss;
    try { miss = await get(SRC, tok.user); } finally { fs.renameSync(movedPath, sourcePath); }
    check('源文件缺失 → 404 SOURCE_FILE_NOT_FOUND（改名测试后已还原）', miss.status === 404 && miss.body && miss.body.code === 'SOURCE_FILE_NOT_FOUND', JSON.stringify(miss.body));

    await dbRun('UPDATE legacy_archive_batches SET source_file = ? WHERE id = ?', ['../' + SOURCE_NAME, batchId]);
    let bad;
    try { bad = await get(SRC, tok.user); } finally { await dbRun('UPDATE legacy_archive_batches SET source_file = ? WHERE id = ?', [SOURCE_NAME, batchId]); }
    check('库内文件名含路径成分 → 403 ILLEGAL_FILE_PATH', bad.status === 403 && bad.body && bad.body.code === 'ILLEGAL_FILE_PATH', JSON.stringify(bad.body));

    // 源文件目录被换成目录联接、指向目录外一个放着同名文件的目录 → 403（codex la16 M2 真实路径锚定）。
    //   做法：source 目录改名让位 → 建联接 source → <实例数据根>/la-outside-<后缀>（内放同名文件）→ 请求 → 拆联接（只删链接本身）→ 改名还原。
    //   清理按步记状态、逐步捕获（codex 18R M2）：替身目录用 mkdtemp 独占新建，只删本次建出的东西；
    //   联接拆不掉时不还原、不删替身，并标记 source 路径不安全，外层收尾不再经它删文件；清理失败不掩盖原始错误。
    {
      const parkedDir = `${sourceDir}.parked-${SUFFIX}`;
      let outsideDir = null, outsideFile = null, parked = false, junctionMade = false, viaLink = null, stepErr = null;
      const cleanupErrs = [];
      try {
        outsideDir = fs.mkdtempSync(path.join(DATA_DIR, 'la-outside-'));
        assertUnderDataDir(outsideDir, '目录外替身目录');
        const f = path.join(outsideDir, SOURCE_NAME);
        fs.writeFileSync(f, Buffer.from('PK\u0003\u0004outside'), { flag: 'wx' }); outsideFile = f;
        fs.renameSync(sourceDir, parkedDir); parked = true;
        fs.symlinkSync(outsideDir, sourceDir, 'junction'); junctionMade = true;
        viaLink = await get(SRC, tok.user);
      } catch (e) { stepErr = e; }
      let linkGone = !junctionMade;
      if (junctionMade) {
        try {
          if (!fs.lstatSync(sourceDir).isSymbolicLink()) throw new Error('source 路径已不是联接，拒绝删除');
          // 只拆本次建的那条联接：目标须是本次的替身目录（codex 18R2 L1；Windows 读回的目标可能带 \\?\ 前缀，统一后比）
          const norm = (p) => path.resolve(String(p).replace(/^\\\\\?\\/, '')).toLowerCase();
          const target = fs.readlinkSync(sourceDir);
          if (norm(target) !== norm(outsideDir)) throw new Error(`联接目标已变（${target}），拒绝删除`);
          fs.unlinkSync(sourceDir);   // 只删联接本身，不进入目标
          linkGone = true;
        } catch (e) { cleanupErrs.push(`拆联接失败：${e.message}`); }
      }
      // 原路径是否已腾空：不跟随链接地判断，只把「不存在」算腾空（悬空链接也算占用）
      const pathFree = (p) => { try { fs.lstatSync(p); return false; } catch (e) { return e.code === 'ENOENT'; } };
      if (parked) {
        if (linkGone && pathFree(sourceDir)) {
          try { fs.renameSync(parkedDir, sourceDir); } catch (e) { cleanupErrs.push(`还原 source 目录失败：${e.message}（原目录暂存在 ${parkedDir}）`); sourceDirUnsafe = true; }
        } else { cleanupErrs.push(`source 路径未腾空，未还原（原目录暂存在 ${parkedDir}）`); sourceDirUnsafe = true; }
      }
      if (!linkGone) { sourceDirUnsafe = true; cleanupErrs.push(`联接仍在，替身目录未删：${outsideDir}`); }
      else if (outsideDir) {
        try { if (outsideFile) fs.unlinkSync(outsideFile); fs.rmdirSync(outsideDir); } catch (e) { cleanupErrs.push(`删替身目录失败：${e.message}`); }
      }
      if (cleanupErrs.length) { cleanupFailures += cleanupErrs.length; cleanupErrs.forEach((m) => console.error(`联接用例清理：${m}`)); }
      check('源文件目录被换成目录联接（指向目录外同名文件）→ 403 ILLEGAL_FILE_PATH，现场已还原',
        !stepErr && !cleanupErrs.length && !!viaLink && viaLink.status === 403 && viaLink.body && viaLink.body.code === 'ILLEGAL_FILE_PATH'
          && fs.existsSync(sourcePath) && !fs.lstatSync(sourceDir).isSymbolicLink() && !!outsideDir && !fs.existsSync(outsideDir),
        stepErr ? `步骤出错：${stepErr.message}` : (viaLink ? `status=${viaLink.status} body=${JSON.stringify(viaLink.body)}` : '未发出请求') + (cleanupErrs.length ? ` 清理：${cleanupErrs.join('；')}` : ''));
    }

    await dbRun(`UPDATE legacy_archive_batches SET status = 'retired' WHERE id = ?`, [batchId]);
    const retired = await get(SRC, tok.user);
    check('批次 retire 后 → 404 LEGACY_ARCHIVE_BATCH_NOT_FOUND', retired.status === 404 && retired.body && retired.body.code === 'LEGACY_ARCHIVE_BATCH_NOT_FOUND', JSON.stringify(retired.body));
  } finally {
    // ===== 收尾：每步各自 try，失败计 cleanupFailures，最后统一核对结果 =====
    const step = async (what, fn) => { try { await fn(); } catch (e) { cleanupFailures++; console.error(`清理失败（${what}）：${e.message}`); } };
    // 删测试批次与恢复原批次在同一事务（codex 18R2 M1）；冲突时整体回滚、测试批次保留作恢复记录
    if (batchId) await step('删测试批次并恢复原批次', () => removeTestBatchAndRestore(batchId));
    if (sourceDirUnsafe) { cleanupFailures++; console.error(`清理跳过：source 路径可能仍是联接，未删源文件与目录（${sourceDir}），需人工核对`); }
    if (createdSourceFile && !sourceDirUnsafe) await step('删源文件', () => { for (const p of [sourcePath, movedPath]) if (fs.existsSync(p)) fs.unlinkSync(p); });
    if (createdSourceDir && !sourceDirUnsafe) await step('删源文件目录', () => { if (fs.existsSync(sourceDir) && fs.readdirSync(sourceDir).length === 0) fs.rmdirSync(sourceDir); });
    for (const id of userIds) await step(`删测试账号 ${id}`, () => dbRun('DELETE FROM users WHERE id = ?', [id]));
    let ok = true, detail = '';
    try {
      if (batchId && await dbGet('SELECT id FROM legacy_archive_batches WHERE id = ?', [batchId])) { ok = false; detail += ' 批次行仍在'; }
      if (createdSourceFile && (fs.existsSync(sourcePath) || fs.existsSync(movedPath))) { ok = false; detail += ' 源文件仍在'; }
      if (originalActiveId) { const r = await dbGet('SELECT status FROM legacy_archive_batches WHERE id = ?', [originalActiveId]); if (!r || r.status !== 'active') { ok = false; detail += ' 原 active 批次未恢复'; } }
      if (userIds.length) { const r = await dbGet(`SELECT COUNT(*) AS n FROM users WHERE id IN (${userIds.map(() => '?').join(',')})`, userIds); if (r.n !== 0) { ok = false; detail += ' 测试账号仍在'; } }
    } catch (e) { ok = false; detail += ' 核对异常：' + e.message; }
    check('收尾：批次行、源文件、测试账号已删，原 active 批次（如有）已恢复', ok, detail.trim());
  }

  // 组0 9 + 就绪 1 + 组1 5 + 组2 4 + 组6 6 + 组2b 4 + 组3 4 + 组4 1 + 组5 4 + 收尾 1 = 39（不含本条锚点）；中途抛错跳过的断言会让本条判红。增删断言要同步改
  const EXPECTED_ASSERTIONS = 39;
  const actual = pass + fail;
  check('断言总数锚（实际 check() 次数 vs 期望值）', actual === EXPECTED_ASSERTIONS, `实际=${actual} 期望=${EXPECTED_ASSERTIONS}`);

  console.log('─────── 历史台账归档 · 源文件下载 e2e 结果 ───────');
  results.forEach((l) => console.log(l));
  console.log(`\n总判定：${fail === 0 && cleanupFailures === 0 ? '✅ PASS' : '❌ FAIL'}（${pass} 通过 / ${fail} 失败${cleanupFailures ? ` / ${cleanupFailures} 次清理异常` : ''}）`);
  return fail + cleanupFailures;
}

(async () => {
  await testEnv.ready();   // 第一条有副作用的语句：自起临时隔离实例（或核对 TEST_* 变量组）
  let code = 1;
  try {
    const e = testEnv.env();
    ROOT = path.join(__dirname, '..');
    BASE = e.baseUrl;
    DB_FILE = e.dbPath;
    DATA_DIR = e.dataDir;
    if (!DATA_DIR) throw new Error('取不到实例数据根（env().dataDir 为 null），无法确定实例 uploads 目录，拒绝继续');
    UPLOADS_ROOT = path.join(DATA_DIR, 'uploads');
    // 被测库也必须落在实例数据根之下（首次写库之前核对；codex 18R HIGH）
    assertUnderDataDir(DB_FILE, '被测库');
    SUFFIX = `${Date.now().toString(36)}${process.pid.toString(36)}`;
    SOURCE_NAME = `历史台账测试 (源文件) ${SUFFIX}.xlsx`;
    if (path.resolve(UPLOADS_ROOT).toLowerCase().startsWith(path.resolve(ROOT).toLowerCase() + path.sep)) throw new Error('实例 uploads 落在检出目录内，拒绝继续');
    code = (await main()) > 0 ? 1 : 0;
  } catch (e) {
    console.error('legacy-archive-api verify 异常：', (e && e.stack) || e);
  } finally {
    try { await testEnv.teardown(); } catch (e) { console.error(`teardown 失败：${e.message}`); code = 1; }
  }
  testEnv.finish(code);
})().catch(async (e) => {
  console.error('legacy-archive-api verify 启动失败：', (e && e.stack) || e);
  try { await testEnv.teardown(); } catch (_) { /* 已在报错路径 */ }
  process.exit(1);
});

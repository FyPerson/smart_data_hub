/**
 * #142 关联组：三条不变量只读探针（方案 docs/local/系统迭代/系统迭代_关联组_方案_20261214_v1.3.md 第五节、第十节人工处置用）
 *
 * 用法：node scripts/probe-sys-rel-group-invariants.js <库文件绝对路径>
 *   只读打开（sqlite3.OPEN_READONLY），不写库、不连任何服务。输出每条违反不变量的组：组编号、组名、有效族根数。
 *   退出码：0 = 零违反；1 = 有违反；2 = 用法错误或库打不开 / 查询失败。
 *
 * 三条不变量（两张表不写外键，本库从不开 PRAGMA foreign_keys，靠写端点事务内校验保证，本探针事后核）：
 *   1. 成员行指向的组存在且未解散；
 *   2. 成员行指向的单存在且自身是族根（derive_root_id 为空）；
 *   3. 未解散的组成员数在 2 到 20 之间（这里按「有效族根数」算：成员行指向存在且自身是族根的单）。
 *
 * 计数口径：本探针按「单据存在且自身是族根」的有效族根数计；写端点提交前的核对（relGroupAssertFinalState）按成员行数计。
 *   两者只有绕过接口直接改库（成员行指向不存在的单据、或指向派生单）时才会不同。
 *
 * 判定逻辑只有一份：findRelGroupInvariantViolations(all)。verify-sys-rel-group.js 直接 require 本文件调用同一个函数，
 * 以各用例结束后的库状态为输入，断言零违反（RC-L2：不另抄一份判定）。
 */
'use strict';

const REL_GROUP_MEMBER_MIN = 2;
const REL_GROUP_MEMBER_MAX = 20;

/**
 * @param {(sql: string, params?: any[]) => Promise<any[]>} all  取全部行的异步函数（调用方传自己的库连接）
 * @returns {Promise<Array<{invariant: 1|2|3, group_id: number, group_name: string|null, effective_roots: number, detail: string}>>}
 */
async function findRelGroupInvariantViolations(all) {
  const groups = await all('SELECT id, name, dissolved_at FROM sys_issue_rel_groups ORDER BY id', []);
  const members = await all(
    `SELECT m.id AS member_id, m.group_id, m.root_issue_id, i.id AS issue_id, i.derive_root_id
       FROM sys_issue_rel_group_members m LEFT JOIN sys_issues i ON i.id = m.root_issue_id
      ORDER BY m.id`, []);

  const groupById = new Map(groups.map(g => [Number(g.id), g]));
  const membersByGroup = new Map();
  for (const m of members) {
    const gid = Number(m.group_id);
    if (!membersByGroup.has(gid)) membersByGroup.set(gid, []);
    membersByGroup.get(gid).push(m);
  }
  const isEffectiveRoot = (m) => m.issue_id != null && m.derive_root_id == null;
  const effectiveRoots = (list) => list.filter(isEffectiveRoot).length;

  const out = [];
  const groupName = (gid) => (groupById.has(gid) ? groupById.get(gid).name : null);

  // 不变量 1 与 2：逐个有成员行的组
  for (const [gid, list] of [...membersByGroup.entries()].sort((a, b) => a[0] - b[0])) {
    const g = groupById.get(gid);
    if (!g) {
      out.push({ invariant: 1, group_id: gid, group_name: null, effective_roots: effectiveRoots(list),
        detail: `组不存在，却有 ${list.length} 条成员行（成员行 ${list.map(m => m.member_id).join(',')}）` });
    } else if (g.dissolved_at) {
      out.push({ invariant: 1, group_id: gid, group_name: g.name, effective_roots: effectiveRoots(list),
        detail: `组已解散（${g.dissolved_at}），却还有 ${list.length} 条成员行（成员行 ${list.map(m => m.member_id).join(',')}）` });
    }
    const missing = list.filter(m => m.issue_id == null);
    const notRoot = list.filter(m => m.issue_id != null && m.derive_root_id != null);
    if (missing.length > 0) {
      out.push({ invariant: 2, group_id: gid, group_name: groupName(gid), effective_roots: effectiveRoots(list),
        detail: `成员行指向的单据不存在：${missing.map(m => `#${m.root_issue_id}`).join(',')}` });
    }
    if (notRoot.length > 0) {
      out.push({ invariant: 2, group_id: gid, group_name: groupName(gid), effective_roots: effectiveRoots(list),
        detail: `成员行指向的单据不是族根（是派生单）：${notRoot.map(m => `#${m.root_issue_id}(根 #${m.derive_root_id})`).join(',')}` });
    }
  }

  // 不变量 3：每个未解散的组（含没有任何成员行的组）
  for (const g of groups) {
    if (g.dissolved_at) continue;
    const list = membersByGroup.get(Number(g.id)) || [];
    const eff = effectiveRoots(list);
    if (eff < REL_GROUP_MEMBER_MIN || eff > REL_GROUP_MEMBER_MAX) {
      out.push({ invariant: 3, group_id: Number(g.id), group_name: g.name, effective_roots: eff,
        detail: `未解散的组有效族根数 ${eff}，应在 ${REL_GROUP_MEMBER_MIN} 到 ${REL_GROUP_MEMBER_MAX} 之间（成员行共 ${list.length} 条）` });
    }
  }
  return out;
}

function formatViolation(v) {
  return `不变量${v.invariant} | 组编号 ${v.group_id} | 组名 ${v.group_name === null ? '（组不存在）' : JSON.stringify(v.group_name)} | 有效族根数 ${v.effective_roots} | ${v.detail}`;
}

async function runCli(argv) {
  const dbPath = argv[2];
  if (!dbPath || argv.length > 3) {
    process.stderr.write('用法：node scripts/probe-sys-rel-group-invariants.js <库文件绝对路径>\n');
    return 2;
  }
  const sqlite3 = require('sqlite3');
  let db = null;
  try {
    db = await new Promise((resolve, reject) => {
      const d = new sqlite3.Database(dbPath, sqlite3.OPEN_READONLY, (e) => (e ? reject(e) : resolve(d)));
    });
    const all = (sql, params = []) => new Promise((resolve, reject) => db.all(sql, params, (e, rows) => (e ? reject(e) : resolve(rows))));
    const violations = await findRelGroupInvariantViolations(all);
    for (const v of violations) console.log(formatViolation(v));
    console.log(violations.length === 0 ? '关联组三条不变量：零违反' : `关联组三条不变量：共 ${violations.length} 条违反`);
    return violations.length === 0 ? 0 : 1;
  } catch (e) {
    process.stderr.write(`探针失败（库打不开或查询出错）：${e && e.message}\n`);
    return 2;
  } finally {
    if (db) await new Promise((resolve) => db.close(() => resolve()));
  }
}

module.exports = { findRelGroupInvariantViolations, formatViolation, runCli, REL_GROUP_MEMBER_MIN, REL_GROUP_MEMBER_MAX };

if (require.main === module) {
  runCli(process.argv).then((code) => { process.exitCode = code; }, (e) => { process.stderr.write(`探针异常：${e && e.stack || e}\n`); process.exitCode = 2; });
}

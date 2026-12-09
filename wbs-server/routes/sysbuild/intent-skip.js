'use strict';
// 平台管理员整理记录时，把对象在途的发送意图（待发送 / 发送失败）记为「无需发送」，不再外发（12-08 移除 / 作废；12-09 codex 371 M-7 换办理人）。
//   写法与 notify.js 记跳过相同：按旧状态条件更新为 sent、last_error 写原因，再留一条 send_intent_attempted（outcome = skipped，via = admin_record）。
//   只在调用方的写事务里用；条件更新没命中（别处刚改过状态）时抛 409，整个事务回滚。
const { writeEvent } = require('./events');
const { operatorNameOf } = require('./confirm-core');
const { makeError } = require('./db');

const OPEN_SQL = "SELECT * FROM sysbuild_send_intents WHERE project_id = ? AND ref_type = ? AND ref_id = ? AND status IN ('pending', 'failed')";

async function openIntentsOf(q, projectId, refType, refId) {
  return q.all(OPEN_SQL + ' ORDER BY id', [projectId, refType, refId]);
}

// intents：openIntentsOf 取出的行（可再按收件人筛）；返回记为无需发送的条数
async function skipIntents(q, user, projectId, intents, why) {
  const lastError = `无需发送：${why}`;
  let skipped = 0;
  for (const intent of intents) {
    const up = await q.run("UPDATE sysbuild_send_intents SET status = ?, last_error = ?, updated_at = datetime('now','localtime') WHERE id = ? AND status = ?", ['sent', lastError, intent.id, intent.status]);
    if (up.changes !== 1) throw makeError(409, 'SYSBUILD_STATE', '通知记录状态已变化，请重试');
    await writeEvent(q, {
      projectId, objectType: 'send_intent', objectId: intent.id, eventType: 'send_intent_attempted',
      payload: {
        intent_id: intent.id, purpose: intent.purpose, ref_type: intent.ref_type, ref_id: intent.ref_id, recipient_user_id: intent.recipient_user_id, channel: intent.channel,
        outcome: 'skipped', from_status: intent.status, to_status: 'sent', attempts_after: intent.attempts, via: 'admin_record', response: { skipped: why },
      },
      operatorId: Number(user.id), operatorName: operatorNameOf(user),
    });
    skipped += 1;
  }
  return skipped;
}

module.exports = { openIntentsOf, skipIntents };

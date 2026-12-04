'use strict';

/**
 * 模型变更日志的写入（#121 C1a2，方案 §3.0.2 第 6 条）。
 *
 * server.js 里原有的 insertModelChangeLog 是回调式、不返回结果、失败只记日志的「尽力写」：它放进共用写锁或事务里，写会落到锁之外，失败也不会让整体回滚。
 * 入锁的路由改用这里的 writeModelChangeLog：await 它，失败抛出，并核对影响行数恰为 1（方案 §3.0.2 第 3 条，经 runExpect；INSERT 没抛错但 changes ≠ 1，
 * 例如 BEFORE INSERT 触发器 RAISE(IGNORE)，抛 500 MC_INVARIANT）。comment-split 的事务整体回滚，change-log 路由返回 500。
 *
 * SQL 与参数序列化只有一个来源 buildModelChangeLogInsert：server.js 的 insertModelChangeLog（仍在待入锁名单里的路由继续用）也调它取 SQL，两边不会各写一份。
 *
 * 写点分类守卫（verify-model-write-classification.js）对 writeModelChangeLog 的调用点有专门规则：每个调用点（裸标识符或成员调用 x.writeModelChangeLog( 都按名字匹配）
 * 必须在共用写锁的事务体（fn）内，或在登记过的事务内函数体内，否则 LOCK_OUTSIDE；出现在 precheck（第 4 个实参）里判 PRECHECK_WRITE（预检只读）。
 */
const { runExpect } = require('./write-lock');

/**
 * 构造变更日志 INSERT 的 SQL 与参数。
 * @param {object} params { modelId, modelName, action, changeType, beforeValue, afterValue, changeSummary, operatorId, operatorName }
 *   beforeValue / afterValue 为真值时 JSON.stringify，否则存 NULL（与原 insertModelChangeLog 逐字一致）
 * @returns {{ sql: string, params: any[] }}
 */
function buildModelChangeLogInsert(params) {
    const { modelId, modelName, action, changeType, beforeValue, afterValue, changeSummary, operatorId, operatorName } = params;
    // #121 C2：离线旧任务历史可保留归档时间（含明确未知NULL）；原调用省略时继续取表的原默认值。
    const explicitTime = Object.prototype.hasOwnProperty.call(params, 'createdAt');
    return {
        sql: `INSERT INTO model_change_logs
         (model_id, model_name, action, change_type, before_value, after_value, change_summary, operator_id, operator_name${explicitTime ? ', created_at' : ''})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?${explicitTime ? ', ?' : ''})`,
        params: [
            modelId,
            modelName,
            action,
            changeType,
            beforeValue ? JSON.stringify(beforeValue) : null,
            afterValue ? JSON.stringify(afterValue) : null,
            changeSummary,
            operatorId,
            operatorName,
            ...(explicitTime ? [params.createdAt] : [])
        ]
    };
}

/**
 * 可等待的变更日志写入：await run(sql, params)；失败抛出（不吞）。
 * run 必须是返回 Promise 的写函数（路由里传 dbRunAsync；事务体里传事务体的本地 run 包装）。
 */
async function writeModelChangeLog(run, params) {
    if (typeof run !== 'function') throw new TypeError('writeModelChangeLog：run 必须是函数');
    const built = buildModelChangeLogInsert(params);
    // 影响行数必须恰为 1（runExpect：不满足抛 ApiError 500 MC_INVARIANT；run 须返回带 changes 的对象，server.js 的 dbRunAsync resolve 的就是 sqlite Statement，带 changes）
    return await runExpect(run, built.sql, built.params, 1);
}

module.exports = { buildModelChangeLogInsert, writeModelChangeLog };

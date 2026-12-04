'use strict';

/**
 * 模型中心运行时持锁探针的违规日志读取（#121 C1a1 修复批 M1）。
 *
 * 探针（routes/model-center/write-lock-probe.js）只在测试实例里装：被拒的锁外写入追加一行 kind = 'violation' 到 <数据根>/mc-write-probe.jsonl，
 * 待入锁名单内放行的写追加 kind = 'pending'。探针只拒写并记日志、接口往往照常 200，所以没有测试会自己读它——
 * 收口点是实例停止的那一刻（scripts/lib/test-instance.js 的 handle.stop()：进程已退出、数据根删除之前；
 * 以及 test-env.js 的退出清理：没走 teardown 的自然结束 / 异常退出路径）读一次，有违规就让测试失败。
 * 本文件只做读取与描述，无依赖，便于 verify-mc-write-lock.js 在临时副本上做变异自证。
 */
const fs = require('fs');
const path = require('path');

// 文件名单一来源：探针模块（server.js 装探针时的 logFile 也引用它）。该模块只依赖 fs / async_hooks，加载无副作用。
const { PROBE_LOG_FILE, PROBE_FATAL_EXIT_CODE } = require('../../routes/model-center/write-lock-probe');

/** 返回违规记录与坏记录数（含读取失败、无法解析、未知 kind）。文件不存在或只有 pending 时两者均为空。 */
function readProbeViolations(dataDir) {
    const out = { violations: [], bad: 0 };
    let text;
    try { text = fs.readFileSync(path.join(dataDir, PROBE_LOG_FILE), 'utf8'); } catch (e) {
        if (e && e.code === 'ENOENT') return out;
        out.bad = 1;
        return out;
    }
    for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        let rec;
        try { rec = JSON.parse(line); } catch (_) { out.bad += 1; continue; }
        if (!rec || (rec.kind !== 'violation' && rec.kind !== 'pending')) { out.bad += 1; continue; }
        if (rec.kind === 'violation') out.violations.push(rec);
    }
    return out;
}

/** 日志问题的说明文字（无问题返回 null）：违规记录前 10 条 + 解析不了的行数 */
function describeProbeProblems(r) {
    if (r.violations.length === 0 && r.bad === 0) return null;
    const head = r.violations.slice(0, 10).map((v) => `  - ${v.key} ${v.verb} ${v.table}：${v.sql}（${v.stack || '无调用栈'}）`).join('\n');
    return `测试实例的 ${PROBE_LOG_FILE} 记录了 ${r.violations.length} 次模型中心锁外写入（该写语句被探针拒绝执行）${r.bad ? `，另有 ${r.bad} 条无效记录（无法解析或类型未知）` : ''}：\n${head}`;
}

/** 已观察到子进程退出时以其退出码为准。同步退出时 Node 可能尚未派发 exit，此时核对本次服务最后一行的探针致命标记。 */
function describeProbeExit(exitCode, serviceLog, attemptOffset) {
    if (exitCode === PROBE_FATAL_EXIT_CODE) return `测试实例的服务进程以退出码 ${PROBE_FATAL_EXIT_CODE} 退出：探针往 ${PROBE_LOG_FILE} 追加记录失败，违规 / pending 记录可能没有落盘（细节见服务日志里的「写日志失败」）`;
    if (exitCode !== null || !serviceLog || !Number.isSafeInteger(attemptOffset) || attemptOffset < 0) return null;
    let fd;
    try {
        fd = fs.openSync(serviceLog, 'r');
        const end = fs.fstatSync(fd).size;
        const start = Math.max(attemptOffset, end - 256 * 1024);
        if (end <= start) return null;
        const bytes = Buffer.alloc(end - start);
        const n = fs.readSync(fd, bytes, 0, bytes.length, start);
        const lines = bytes.toString('utf8', 0, n).trimEnd().split('\n');
        if (start > attemptOffset) lines.shift(); // 窗口第一行可能只是普通日志的一段。
        const marker = `[mc-write-probe] 写日志失败（测试实例以退出码 ${PROBE_FATAL_EXIT_CODE} 立即退出）: `;
        if (lines.at(-1)?.startsWith(marker)) return `测试实例的服务日志报告探针写日志失败，${PROBE_LOG_FILE} 可能缺少记录`;
    } catch (_) { /* 没有可读的服务日志，不能据此推断退出码。 */ }
    finally { if (fd !== undefined) fs.closeSync(fd); }
    return null;
}

module.exports = { PROBE_LOG_FILE, PROBE_FATAL_EXIT_CODE, readProbeViolations, describeProbeProblems, describeProbeExit };

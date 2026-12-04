'use strict';

/**
 * 自由文本里的控制字符判定（#121 C5a / #241）。
 *
 * 判定集合：码点区间 0x00–0x1F（C0，含换行 / 回车 / 制表）、0x7F（DEL）、0x85（NEL）、0x2028–0x2029（行 / 段分隔符）。
 * 同一个集合在下列位置各有一份（互不引用，以后改其中一处，对照其余各处）：
 *   · 本文件 CONTROL_RANGES（服务端自由文本入口：注册 / 批量注册 / 编辑信息 / 保存版本 / 伴生表描述派生）；
 *   · routes/model-center/prepare-output.js 约 :26（CONTROL_CHARS，ODS 列名与列说明的校验）与 :28（回显用的 label 里的替换）各一条正则；
 *   · public/assets/js/model-page-ods.js 约 :118 的 controlRun（模型页 ODS 表单的列文本）；
 *   · public/assets/js/model-script-gen.js 约 :3470 的 controlRun（生成器清洗脚本里的注释文本）与约 :3541（被拦列名回显里的替换），各一条同集合的正则；
 *     该文件约 :3306 的 sqlLineComment 是另一个更窄的集合（只去 0x00–0x08、0x0B、0x0C、0x0E–0x1F，换行另处理），不属于这一组。
 * 前端与生成器文件是浏览器脚本，服务端不引；本文件不改动它们。
 *
 * 区间用数字常量写，不用正则字面量里的转义序列（编辑工具会把转义序列落盘成真字符）。
 */
const CONTROL_RANGES = Object.freeze([[0x00, 0x1f], [0x7f, 0x7f], [0x85, 0x85], [0x2028, 0x2029]]);

function isControlCodePoint(cp) {
    for (const [lo, hi] of CONTROL_RANGES) if (cp >= lo && cp <= hi) return true;
    return false;
}

/** value 不是字符串返回 false；否则逐字符看码点，落在 CONTROL_RANGES 任一区间返回 true */
function hasControlChar(value) {
    if (typeof value !== 'string') return false;
    for (const ch of value) {
        if (isControlCodePoint(ch.codePointAt(0))) return true;
    }
    return false;
}

/**
 * 把连续的控制字符各换成一个空格（一段连续的控制字符 = 一个空格），不去首尾空白；非字符串原样返回。
 * 用于：伴生表描述从主表派生时（存量主表描述可能含多行）、错误文案回显用户给的原文时。
 */
function stripControlChars(text) {
    if (typeof text !== 'string') return text;
    let out = '';
    let inRun = false;
    for (const ch of text) {
        if (isControlCodePoint(ch.codePointAt(0))) {
            if (!inRun) { out += ' '; inRun = true; }
        } else {
            out += ch;
            inRun = false;
        }
    }
    return out;
}

/**
 * 注册 / 批量注册两个入口共用：请求体里的 source_system、table_comment 只收文本（字符串，或没带 / null）。
 * 逐字段按「源系统 → 表描述」的顺序判，每个字段先判类型、再判控制字符；返回第一个问题的中文原因，没有问题返回 null。
 * 类型规则不靠「转成文本再判」：数据库驱动对数组与对象存的是字面的 [object Object]（内存库实测），所以非文本值一律直接拒绝。
 */
function freeTextError(fields) {
    const f = fields || {};
    const checks = [['source_system', '源系统'], ['table_comment', '表描述']];
    for (const [key, label] of checks) {
        const v = f[key];
        if (v !== undefined && v !== null && typeof v !== 'string') return `${label}必须是文本`;
        if (hasControlChar(v)) return `${label}不能包含换行或控制字符`;
    }
    return null;
}

module.exports = { hasControlChar, stripControlChars, freeTextError, CONTROL_RANGES };

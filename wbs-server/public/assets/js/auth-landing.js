'use strict';

// 登录成功和页面权限不足使用同一角色落点。
// 2026-12-04 用户定：除只读账号外，登录后默认进系统迭代；只读账号仍进统计中心（沿用 #121 C6）。
function signedInLanding(role) {
    return role === 'viewer' ? '/Statistics.html' : '/Sys_Iteration.html';
}

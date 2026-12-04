'use strict';

// 登录成功和页面权限不足使用同一角色落点。
function signedInLanding(role) {
    return role === 'viewer' ? '/Statistics.html' : '/My_Workspace.html';
}

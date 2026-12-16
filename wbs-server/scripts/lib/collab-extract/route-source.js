'use strict';
// 各专项守卫只读取工厂里实际登记的路由源码。避免因读错文件、错挂第二个
// router 或仍只认 app.METHOD，导致查到同名常量但没检查实际路由。
const acorn = require('acorn');
const assert = require('node:assert/strict');
const verbs = new Set(['get','post','put','delete','patch','head','options']);
function routeSource(source) {
    const text = source.replace(/\r\n/g,'\n');
    const ast = acorn.parse(text,{ecmaVersion:'latest'});
    const factories = ast.body.filter(n =>
        n.expression?.type==='AssignmentExpression' &&
        n.expression.left.object?.name==='module' && n.expression.left.property?.name==='exports' &&
        n.expression.right.id?.name==='createDataCollab');
    assert.equal(factories.length,1,'唯一协作工厂');
    const nodes = factories[0].expression.right.body.body;
    const groups = { router:[], routerAfterErr:[] };
    for(const n of nodes){
        const c = n.expression;
        if(c?.type!=='CallExpression')continue;
        const receiver=c.callee.object?.name;
        const url=c.arguments[0]?.value;
        if(!Object.hasOwn(groups,receiver) && !url?.startsWith?.('/api/collab/'))continue;
        const method=c.callee.property?.name;
        assert(!c.callee.computed && verbs.has(method) && typeof url==='string' && url.startsWith('/api/collab/'),
            '协作注册形态无法识别');
        const late=method==='delete'&&url==='/api/collab/attachments/:attId';
        assert.equal(receiver,late?'routerAfterErr':'router',
            late?'附件删除必须位于 routerAfterErr':'其他协作路由必须位于 router');
        groups[receiver].push(n);
    }
    assert(groups.router.length>0,'缺少前段路由');
    assert.equal(groups.routerAfterErr.length,1,'缺少或重复注册附件删除');
    return { text, ast, nodes, groups };
}
module.exports = routeSource;

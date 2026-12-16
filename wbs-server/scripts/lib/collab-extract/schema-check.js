'use strict';
// 用实际入口的调用表达式和工厂执行排队检查。只在此脚本的 VM 里提供记录器，
// 不向业务文件增加测试导出、钩子或等待。
const assert = require('node:assert/strict');
const vm = require('node:vm');
const {createRequire} = require('node:module');
const path = require('node:path');
const {parse, wbs, server} = require('./layout');
const baseline = require('../../fixtures/collab-extract/static.json');
const schema = 'routes/data-collab/schema.js';
const depNames = ['db','dbRunAsync','dbGetAsync','dbAllAsync','UPLOAD_DIR','logger','recordCoreSchemaIncomplete','recordCoreInitFailure'];
const stateName = 'COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE';
const gate = 'requireCollabQualityDualCheckSchemaReady';
const raw = (s,n) => s.slice(...n.range);
function exact(text,needle,description){
    assert.equal(text.split(needle).length,2,description);
}
function restoreRegistrations(entry,parts){
    const part = id => parts.find(p=>p.id===id).body;
    const readyLine = '            collab_dualcheck: () => collabSchema.getReadiness(),';
    const startupLine = '    collabSchema.startupTasks();';
    exact(entry,readyLine,'就绪只读取一次');
    exact(entry,startupLine,'启动任务只调用一次');
    return entry.replace(readyLine,()=>part('S25')).replace(startupLine,()=>part('S62')+'\n'+part('S63'));
}
function visit(n,fn){
    if(!n || typeof n.type !== 'string')return;
    fn(n);
    for(const [k,v] of Object.entries(n)){
        if(['range','loc','tokens'].includes(k))continue;
        if(Array.isArray(v))v.forEach(x=>visit(x,fn));
        else if(v&&typeof v==='object')visit(v,fn);
    }
}
function fromServer(source){
    const { body }=parse(source);
    const init=body.find(s=>s.type==='FunctionDeclaration'&&s.id.name==='initTable');
    const list=init.body.body.slice(-2);
    const startup=body.find(s=>s.expression?.callee?.object?.name==='app' && s.expression.callee.property.name==='listen');
    const tasks=startup.expression.arguments.at(-1).body.body.filter(n=>n.expression?.callee?.object?.name==='collabSchema');
    assert.equal(tasks.length,1,'listen 内有且仅有一处启动调用');
    assert.equal(raw(source,tasks[0]),'collabSchema.startupTasks();','启动任务调用原文');
    const make=body.findIndex(s=>s.declarations?.[0]?.init?.callee?.name==='createCollabSchema');
    assert(make>0 && body[make+1]?.declarations?.[0]?.init?.callee?.name==='createDataCollab','唯一 schema 紧挨路由之前同步创建');
    const create=body[make].declarations[0];
    assert.equal(create.id.name,'collabSchema');
    const args=create.init.arguments;
    assert.equal(args.length,1);
    assert(args[0].type==='ObjectExpression' && args[0].properties.every(p=>p.shorthand&&p.key.name===p.value.name),'直接传值，禁止访问器');
    assert.deepEqual(args[0].properties.map(p=>p.key.name).sort(),[...depNames].sort(),'schema 依赖全集');
    assert(body.slice(0,make).some(n=>n.declarations?.some(d=>d.id.name==='db')),'先声明数据库');
    const calls=[];
    for(const s of list)visit(s,n=>{
        if(n.type==='CallExpression'&&n.callee.object?.name==='collabSchema')calls.push(raw(source,n));
    });
    assert.deepEqual(calls,[
        'collabSchema.createBaseTables(db)',
        'collabSchema.alterPartA(db, safeAlterAddColumn)',
        'collabSchema.alterPartB(db, safeAlterAddColumn)',
        'collabSchema.alterPartC(db, safeAlterAddColumn)',
        'collabSchema.verify()','collabSchema.runDualCheckMigration()'
    ],'四段原位直传与健康、迁移调用顺序');
    const alter=body.find(s=>s.type==='FunctionDeclaration'&&s.id.name==='safeAlterAddColumn');
    return {init:list.map(s=>raw(source,s)).join('\n'),alter:raw(source,alter),tasks:raw(source,tasks[0]),create:raw(source,body[make])};
}
function verify(entry,source){
    exact(entry,'createCollabSchema({','只创建一个 schema 实例');
    exact(entry,'collabSchema.startupTasks();','启动任务只调用一次');
    exact(entry,'requireCollabQualityDualCheckSchemaReady: collabSchema.requireDualCheckSchemaReady','路由使用同一实例闸门');
    exact(entry,'collab_dualcheck: () => collabSchema.getReadiness(),','就绪读取同一个实例');
    assert(!entry.includes(stateName),'入口不得保留状态副本');
    exact(source,'const '+stateName+' = { ready: false, error: null };','初值未就绪且无错误');
    exact(source,'if (!'+stateName+'.ready) {','迁移中未就绪分支保留');
    exact(source,"code: 'COLLAB_QUALITY_DUALCHECK_SCHEMA_INITIALIZING'",'初始化期间仍拒绝提交');
    const body=parse(source);
    assert.equal(body.tokens.filter(t=>t.type==='Identifier'&&t.value===stateName).length,30,'1 个声明与 29 个实际读写点');
    const factory=body.body.find(n=>n.expression?.right?.id?.name==='createCollabSchema')?.expression.right;
    assert(factory && !factory.async && !factory.generator,'同步工厂');
    const named=factory.body.body.filter(n=>n.type==='FunctionDeclaration');
    for(const name of ['createBaseTables','alterPartA','alterPartB','alterPartC','verifyV2CollabSchema']){
        const f=named.find(n=>n.id.name===name);
        assert(f&&!f.async&&!f.generator,name+' 只同步入队');
        visit(f.body,n=>{
            assert(!['AwaitExpression','YieldExpression'].includes(n.type),'段内禁止等待');
            if(n.type==='CallExpression')assert(!/^(?:setImmediate|setInterval|setTimeout|process\.nextTick|queueMicrotask)$/.test(raw(source,n.callee)),'段内禁止延迟入队');
        });
    }
    const start=named.find(n=>n.id.name==='startupTasks').body.body;
    assert.equal(start.length,2,'两个独立启动任务');
    assert(start.every(n=>n.expression?.callee?.name==='setImmediate'),'两次 setImmediate');
    assert(!start[0].expression.arguments[0].async && start[1].expression.arguments[0].async,'先巡检再恢复');
    fromServer(entry);
}
function wire(entry,source){
    const parts=fromServer(entry);
    const events=[],tasks=[],errors=[],queue=[];
    const db={};
    let window='outer',tail;
    for(const m of ['run','get','all'])db[m]=function(sql,...args){
        assert.equal(this,db);
        queue.push({method:'db.'+m,text:sql,window});
        if(sql==='SELECT 1')tail=args.at(-1);
        return db;
    };
    db.serialize=fn=>{
        assert.equal(window,'outer');
        window='serial';fn();window='closed';
    };
    const requireLocal=createRequire(path.join(wbs,schema));
    const context={
        db,UPLOAD_DIR:'synthetic-root',module:{exports:{}},
        CORE_INIT_STATE:{ready:false,error:null},
        logger:{info(){},warn(){},error:s=>errors.push(s)},
        recordCoreInitFailure:e=>{if(!context.CORE_INIT_STATE.error)context.CORE_INIT_STATE.error=e;},
        recordCoreSchemaIncomplete:()=>assert.fail('不应进入合成 DB 回调'),
        setImmediate:fn=>tasks.push(fn),
        dbRunAsync:async sql=>{events.push('resume');assert.match(sql,/UPDATE collab_requests/);return {changes:0};},
        dbGetAsync:async()=>{},dbAllAsync:async sql=>{events.push('diag');assert.match(sql,/validation_started_at IS NULL/);return [];},
        require:name=>{
            if(name==='../../utils/collab-attachment-versioning')return {
                async scanOrphansAndDanglingPointers(opts){
                    assert.equal(opts.db,db);
                    assert.equal(opts.dbAsync.allAsync,context.dbAllAsync);
                    events.push('scan');
                    throw Error('C196 合成巡检异常');
                }
            };
            assert(['path','../../utils/collab-validation-status','../../utils/health-ready'].includes(name));
            return requireLocal(name);
        }
    };
    vm.createContext(context,{codeGeneration:{strings:false,wasm:false}});
    const run=code=>vm.runInContext(code,context,{timeout:3000});
    run(source);
    context.createCollabSchema=context.module.exports;
    run(parts.create+'\n'+parts.alter);
    assert.equal(queue.length,0,'工厂创建期间无入队');
    assert.equal(tasks.length,0,'工厂创建期间不调度');
    return {run,parts,context,events,tasks,errors,queue,getTail:()=>tail};
}
function compareQueue(entry,source){
    const x=wire(entry,source);
    x.run(x.parts.init);
    const expected=baseline.rows.map(r=>({method:r.method,text:r.text,window:r.lane==='外层'?'outer':'serial'}));
    assert.deepEqual(x.queue,expected,'全部 110 条语句文本、顺序和排队窗口');
    assert.equal(typeof x.getTail(),'function','迁移必须从尾查询回调触发');
    assert.equal(x.tasks.length,0,'建表期间不得提前启动任务');
    return x;
}
async function exercise(entry,source){
    const x=compareQueue(entry,source);
    const state=x.context.CORE_INIT_STATE;
    const cause=new Error('既有 core 错误');
    state.error=cause;
    x.getTail()(null);
    assert.equal(state.error,cause);
    assert.equal(state.ready,false,'前序错误不能被尾部置绿');
    assert.equal(x.queue.length,111);
    assert.match(x.queue.at(-1).text,/PRAGMA table_info\(collab_quality_record\)/);
    assert.equal(x.queue.at(-1).window,'closed');
    const good=compareQueue(entry,source);
    good.getTail()(null);
    assert.equal(good.context.CORE_INIT_STATE.ready,true);
    const failed=compareQueue(entry,source);
    failed.getTail()(cause);
    assert.equal(failed.context.CORE_INIT_STATE.error,cause);
    assert.equal(failed.context.CORE_INIT_STATE.ready,false);
    x.run(x.parts.tasks);
    assert.equal(x.tasks.length,2);
    await x.tasks[0]();
    await x.tasks[1]();
    assert.deepEqual(x.events,['scan','resume','diag'],'巡检拒绝不阻断恢复');
    assert.equal(x.errors.length,1);
    assert.match(x.errors[0],/collab-integrity.*C196 合成巡检异常/);
    console.log('PASS 110 条原文和窗口，8 项注入，单例，3 种 core 结局，两个启动任务与巡检失败隔离');
}
function mutations(red) {
    const run=f=>verify(f[server],f[schema]);
    red(server,'const collab = createDataCollab({','void 0;\nconst collab = createDataCollab({','实例不相邻',run,'唯一 schema 紧挨路由之前同步创建');
    red(server,'collabSchema.requireDualCheckSchemaReady','collabSchema.verify','闸门接错',run,'路由使用同一实例闸门');
    red(server,'collabSchema.getReadiness()','correctionModule.getReadiness()','就绪接错',run,'就绪读取同一个实例');
    red(server,'collabSchema.startupTasks();','collabSchema.startupTasks(); collabSchema.startupTasks();','重复调度',run,'启动任务只调用一次');
    red(schema,'const '+stateName+' = { ready: false','const '+stateName+' = { ready: true','初态放行',run,'初值未就绪且无错误');
    red(schema,'function alterPartB(','async function alterPartB(','异步建表',run,'alterPartB 只同步入队');
    red(schema,'function alterPartB(db, safeAlterAddColumn) {','function alterPartB(db, safeAlterAddColumn) {\n    setImmediate(()=>{});','延迟入队',run,'段内禁止延迟入队');
    red(schema,'        request_type TEXT NOT NULL,','         request_type TEXT NOT NULL,','建表模板改空格',f=>compareQueue(f[server],f[schema]),'全部 110 条语句文本、顺序和排队窗口');
    red(schema,'setImmediate(async () => {','setTimeout(async () => {','改启动调度',run,'两次 setImmediate');
}
module.exports={depNames,verify,exercise,mutations,restoreRegistrations};

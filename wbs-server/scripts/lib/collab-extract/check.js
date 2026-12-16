'use strict';
// 先独立核对作用域、挂载与逆向还原。最后再核生成器的完整输出，防止额外夹带。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const scope = require('eslint-scope');
const L = require('./layout');
const schemaChecks = require('./schema-check');
const schema = 'routes/data-collab/schema.js';
const withSchema = stage => stage === 'J3' || stage === 'Z1';
const {server,api,shared,original,parse,sha,locate,read}=L;
const keys = a => [...a].sort();
const routeGlobals = 'Array Buffer Date Error JSON Math Number Object Promise Set String URL clearTimeout console module parseInt require setTimeout undefined'.split(' ');
const shareGlobals = 'Array Number Object Set String module require'.split(' ');
const knownDeps = ('UPLOAD_DIR db dbGetAsync dbAllAsync dbRunAsync logger authenticateToken requireAdmin requireNonViewer '+
    'requireExporterOrNonViewer requirePublisherOrAdmin requireCollabQualityDualCheckSchemaReady '+
    'dingtalkNotify collabSubmitHelpers readSystemConfig isNotifyAdminOnSubmitEnabled isReadonlyLeaderId '+
    'getMssqlPool getMysqlPool decryptPassword SUBMIT_PASSTHRU_CODES mcProbeLib').split(' ');
const oldTree=parse(original);
const chunks=locate(original);
const get=(s,n)=>s.slice(...n.range);
const methods=['get','post','put','delete','patch','options','head'];
const marker={errorMiddleware:true};
function walk(n,visit) {
    if(!n||!n.type)return;
    visit(n);
    for(const key of Object.keys(n)){
        if(['tokens','range','loc','comments'].includes(key))continue;
        const v=n[key];
        if(Array.isArray(v))v.forEach(x=>walk(x,visit));else if(v&&typeof v==='object')walk(v,visit);
    }
}
function boundNames(d){
    if(d.type==='Identifier')return [d.name];
    assert.equal(d.type,'ObjectPattern');
    return d.properties.map(p=>{assert(p.shorthand&&!p.computed&&p.value.type==='Identifier','不接受依赖别名或默认值');return p.value.name;});
}
const declarations=body=>body.filter(n=>n.type==='VariableDeclaration').flatMap(n=>n.declarations);
function analyze(file,text) {
    const tree=parse(text);
    const info=scope.analyze(tree,{nodejsScope:true,ecmaVersion:2023,sourceType:'script',optimistic:true});
    const unbound=keys(new Set(info.globalScope.through.map(x=>x.identifier.name)));
    const expected=keys(file===shared?shareGlobals:file===schema?['require','module','Promise','setImmediate']:routeGlobals);
    assert.deepEqual(unbound,expected,file+' 自由变量全集');
    const imports=declarations(tree.body).filter(x=>x.init?.callee?.name==='require').flatMap(d=>boundNames(d.id));
    const allowed=file===shared?'path ARCHIVE_EXTS ARCHIVE_SIZE_BY_EXT ARCHIVE_MAX_SIZE':
        file===schema?'path collabVersioning assertSqlValidationStatus':
        'express fs path multer formatNotifyReadTime collabVersioning isArchiveExt assertSqlValidationStatus VALIDATION_MODES '+
        'EXTERNAL_DB_CONNECTION_TYPE DB_CONNECTION_TYPES_RELATIONAL isRegisteredExternalSource externalSourceSqlFilter '+
        'COLLAB_REQUESTER_DEPTS maskPhone COLLAB_ATTACHMENT_RULES COLLAB_ALLOWED_EXTS_UNION normalizeAttachmentExt COLLAB_CHAT_ADMIN_ID addRealChatMember';
    assert.deepEqual(keys(imports),keys(allowed.split(' ')),file+' 引入的绑定全集');
    if(file===shared)return tree;
    const shells=tree.body.filter(n=>n.expression?.type==='AssignmentExpression' && get(text,n.expression.left)==='module.exports');
    assert.equal(shells.length,1,'只导出一个工厂');
    const fn=shells[0].expression.right;
    assert.equal(fn.params[0].name,'deps');
    const names=declarations(fn.body.body).filter(d=>d.init?.name==='deps').flatMap(d=>boundNames(d.id));
    assert.deepEqual(keys(names),keys(file===schema?schemaChecks.depNames:knownDeps),'依赖解构全集');
    const inner=info.acquire(fn,true);
    for(const name of names){
        const v=inner.set.get(name);
        assert(v && v.references.some(r=>r.isRead()),name+' 必须真实使用');
    }
    return fn.body;
}

function parseRoute(src,c,receiver) {
    const cal=c.callee;
    assert(!cal.computed && methods.includes(cal.property.name),'未识别的协作注册方法');
    const [url,...args]=c.arguments;
    assert(url.type==='Literal'&&typeof url.value==='string'&&url.value.startsWith('/api/collab/'),'必须是完整的协作路径');
    const last=args.pop();
    assert(['FunctionExpression','ArrowFunctionExpression'].includes(last?.type),'缺处理函数');
    const method=cal.property.name;
    if(receiver!=='app')assert.equal(receiver,method==='delete'&&url.value==='/api/collab/attachments/:attId'?'routerAfterErr':'router','附件删除在错误层后且仅此一条');
    return {method,path:url.value,mw:args.map(a=>get(src,a)),handler:sha(get(src,last))};
}
function inventory(body,src) {
    const map={router:[],routerAfterErr:[]},allowed=new Set();
    for(const n of body.body){
        const c=n.expression;
        if(c?.type!=='CallExpression')continue;
        const r=c.callee.object?.name;
        if(!Object.hasOwn(map,r))continue;
        allowed.add(c);map[r].push(parseRoute(src,c,r));
    }
    walk(body,n=>{
        if(n.type==='CallExpression'&&Object.hasOwn(map,n.callee.object?.name))assert(allowed.has(n),'不能动态增加或嵌套路由');
    });
    assert.deepEqual([map.router.length,map.routerAfterErr.length],[31,1],'两个路由器的端点数量');
    return map;
}
function expanded(src,tree,map,active) {
    const out=[],mounts=[];
    for(const n of tree.body){
        const c=n.expression;
        if(c?.type!=='CallExpression'||c.callee.object?.name!=='app')continue;
        const first=c.arguments[0],key=c.callee.property.name;
        if(first?.object?.name==='collab'){
            assert(active&&key==='use'&&c.arguments.length===1&&!first.computed&&Object.hasOwn(map,first.property.name),'完整路径路由器无前缀挂载');
            const label=first.property.name;
            mounts.push(label);out.push(...map[label]);
        } else if(first?.value?.startsWith?.('/api/collab/')){
            assert(!active,'入口残留直接注册');out.push(parseRoute(src,c,'app'));
        } else if(key==='use'&&first?.params?.length===4&&get(src,first).includes("startsWith('文件名为空')")){
            out.push(marker);
        } else {
            // 保留所有其他顶层注册作为相对位置参照（包括换壳四端点）。
            out.push({other:sha(get(src,c))});
        }
    }
    assert.deepEqual(mounts,active?['router','routerAfterErr']:[],'实际挂载各一次且顺序正确');
    assert.equal(out.filter(x=>x.errorMiddleware).length,1,'错误中间件唯一');
    return out;
}
const expected=expanded(original,oldTree,null,false);
function checkRoutes(files,active){
    // 就绪和 listen 两条接线由独立的初始化核对负责。其余注册仍与原始版本逐个比较。
    const source=files[schema]?schemaChecks.restoreRegistrations(files[server],chunks):files[server];
    const tree=parse(source);
    const body=analyze(api,files[api]);
    const map=inventory(body,files[api]);
    const real=expanded(source,tree,map,active);
    assert.deepEqual(real,expected,'实际注册序列含顺序、完整路径、中间件实参、处理函数和错误层');
    assert.deepEqual([...map.router,marker,...map.routerAfterErr],expected.filter(x=>!x.other),'工厂内 31+错误层+1');
    const declarationsInServer=declarations(tree.body);
    const factory=declarationsInServer.filter(d=>d.init?.callee?.name==='createDataCollab');
    assert.equal(factory.length,Number(active),'工厂实例化次数');
    if(active){
        const arg=factory[0].init.arguments[0];
        assert(arg.type==='ObjectExpression'&&arg.properties.every(p=>
            files[schema] && p.key.name==='requireCollabQualityDualCheckSchemaReady'
                ? get(source,p.value)==='collabSchema.requireDualCheckSchemaReady'
                : p.shorthand&&p.key.name===p.value.name),'原绑定注入');
        assert.deepEqual(keys(arg.properties.map(p=>p.key.name)),keys(knownDeps),'平台提供的依赖全集');
    }
    return map;
}
function once(text,part,name){
    const i=text.indexOf(part);
    assert(i>=0&&text.indexOf(part,i+1)<0,name+' 逐字出现恰好一次');
}
function provenance(stage,files){
    const active=stage!=='J1';
    const reverted=files[api].replace(/^(?:router|routerAfterErr)\.(get|post|put|delete)\('\/api\/collab\//gm,
        (_,m)=>"app."+m+"('/api/collab/");
    const moved=chunks.filter(s=>(s.stage==='J1'||(withSchema(stage)&&s.stage==='J3'))&&s.kind==='原样搬迁');
    for(const c of moved){
        const common=c.target==='wbs-server/'+shared;
        once(common?files[shared]:c.stage==='J3'?files[schema]:reverted,c.body,c.id);
        if(common||active)assert(!files[server].includes(c.body),c.id+' 旧段应已移除');
        else once(files[server],c.body,c.id+' 旧段');
    }
    // 全入口逐字核验覆盖短段的重复单行。两条禁改段另外单独查一次及字节。
    for(const c of chunks.filter(c=>c.id==='S45'||c.id==='S50'))once(files[server],c.body,c.id+' 原地保留');
    const expectedTemplates=[];
    walk(oldTree,n=>{
        if(n.type==='TemplateLiteral'&&n.loc.start.line!==n.loc.end.line&&moved.some(c=>n.loc.start.line>=c.start&&n.loc.end.line<=c.end))
            expectedTemplates.push(get(original,n));
    });
    const actual=[];
    for(const file of [shared,api,...(withSchema(stage)?[schema]:[])]){
        walk(parse(files[file]),n=>{if(n.type==='TemplateLiteral'&&n.loc.start.line!==n.loc.end.line)actual.push(get(files[file],n))});
    }
    assert.deepEqual(keys(actual),keys(expectedTemplates),'多行模板原始字符含缩进完全一致');
    const built=L.build(stage);
    for(const file of Object.keys(built))assert.equal(sha(files[file]),sha(built[file]),file+' 白名单变换之外零差异');
    return {moved:moved.length,multiline:actual.length};
}
function check(stage,files){
    assert(['J1','J2','J3','Z1'].includes(stage));
    if(withSchema(stage)){
        analyze(schema,files[schema]);
        schemaChecks.verify(files[server],files[schema]);
    }
    analyze(shared,files[shared]);checkRoutes(files,stage!=='J1');
    return provenance(stage,files);
}
function smoke(files){
    const realShared=require(path.join(L.wbs,shared));
    assert.deepEqual(keys(Object.keys(realShared)),keys(L.exports7));
    const ref=require('../../fixtures/collab-extract/static.json');
    assert.deepEqual(realShared.COLLAB_ALLOWED_EXTS_UNION,ref.union);
    for(const [k,v] of Object.entries(ref.exts))assert.deepEqual(realShared.COLLAB_ATTACHMENT_RULES[k].exts,v);
    const names=['ISSUE_EFFECTIVE_EXTS','ISSUE_LITE_ALLOWED_EXTS'];
    const readback=declarations(parse(files[server]).body).filter(d=>names.includes(d.id.name));
    const archive=require('../../../utils/attachment-archive');
    const computed=readback.map(d=>require('node:vm').runInNewContext(get(files[server],d.init),{
        COLLAB_ALLOWED_EXTS_UNION:realShared.COLLAB_ALLOWED_EXTS_UNION,isArchiveExt:archive.isArchiveExt
    }));
    assert.deepEqual(JSON.parse(JSON.stringify(computed)),[ref.issue,ref.issueLite],'两处真实扩展名表达式');
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'c196-factory-'));
    try{
        const observations=[];
        const cfg=Object.fromEntries(knownDeps.map(k=>[k,()=>{throw Error('工厂加载阶段不得调用 '+k)}]));
        cfg.UPLOAD_DIR=dir;
        cfg.mcProbeLib={bindMulterForProbe(m){assert(fs.existsSync(path.join(dir,'collab')));observations.push(m.limits.files)}};
        const pair=require(path.join(L.wbs,api))(cfg);
        assert.deepEqual(observations,[5,15],'建目录、两次上传探针的顺序');
        assert.deepEqual(keys(Object.keys(pair)),['router','routerAfterErr']);
        const live=[...pair.router.stack,...pair.routerAfterErr.stack].map(l=>[l.route.path,Object.keys(l.route.methods),l.route.stack.length]);
        assert.deepEqual(live,expected.filter(x=>x.path).map(x=>[x.path,[x.method],x.mw.length+1]),'Express 工厂真实注册');
    }finally{
        if(fs.existsSync(path.join(dir,'collab')))fs.rmdirSync(path.join(dir,'collab'));
        fs.rmdirSync(dir);
    }
}
function mutation(files,stage){
    const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'c196-mutations-'));
    function red(file,needle,sub,label,fn,expectedName){
        const text=files[file];once(text,needle,'变异对象 '+label);
        const mutant=text.replace(needle,()=>sub);assert.notEqual(mutant,text);
        const p=path.join(tmp,path.basename(file));
        fs.writeFileSync(p,mutant);
        let caught;
        try{fn({...files,[file]:fs.readFileSync(p,'utf8')})}catch(e){caught=e}
        assert(caught&&caught.message.includes(expectedName),label+' 应命中 '+expectedName+' 实际 '+caught?.message.slice(0,120));
        console.log('RED',label,'→',expectedName);
        fs.unlinkSync(p);
    }
    red(api,'getMssqlPool, getMysqlPool,','getMssqlPool,','漏注入 getMysqlPool',f=>analyze(api,f[api]),api+' 自由变量全集');
    red(shared,"const path = require('path');",'','漏引入 path',f=>analyze(shared,f[shared]),shared+' 自由变量全集');
    red(api,'const router = express.Router();','const router = express.Router(); unknownGlobal();','新增未登记全局',f=>analyze(api,f[api]),api+' 自由变量全集');
    red(api,"router.get('/api/collab/requests', authenticateToken,","router.get('/api/collab/requests', requireAdmin,",'中间件替换',f=>checkRoutes(f,stage!=='J1'),stage!=='J1'?'实际注册序列':'工厂内 31');
    red(api,"routerAfterErr.delete('/api/collab/attachments/:attId'","router.delete('/api/collab/attachments/:attId'",'DELETE 跨层',f=>checkRoutes(f,stage!=='J1'),'附件删除在错误层后');
    red(server,'// multer 错误处理（文件过大、超出数量等）','// error','原错误层文字',f=>provenance(stage,f),'S50 原地保留');
    if(withSchema(stage)){
        red(schema,'db, dbRunAsync, dbGetAsync, dbAllAsync,','db, dbGetAsync, dbAllAsync,','初始化漏注入 dbRunAsync',f=>analyze(schema,f[schema]),schema+' 自由变量全集');
        schemaChecks.mutations(red,files);
    }
    if(stage==='Z1'){
        const anchor='    isWritableDbType,';
        red(server,anchor,anchor+'\n    externalSourceSqlFilter,','恢复闲置引入',f=>provenance(stage,f),server+' 白名单变换之外零差异');
    }
    if(stage!=='J1'){
        const mount='app.use(collab.router);';
        red(server,mount,'','漏挂 router',f=>checkRoutes(f,true),'实际挂载各一次');
        red(server,mount,mount+'\n'+mount,'重复挂 router',f=>checkRoutes(f,true),'实际挂载各一次');
    }
    fs.rmdirSync(tmp);
}
// 替身日志对 userIds 只报长度，对 msgParam 也只报长度。补取原提交与模块中
// 实际调用 sendMarkdownToUser 的参数。VM 只注入本地纯函数和记录器，不加载服务。
async function notification(text){
    const blocks=[],functions=[];
    walk(parse(text),n=>{
        if(n.type==='ArrowFunctionExpression'&&n.async&&!n.params.length&&
            get(text,n).includes("'NOTIFY_ADMIN_SUBMIT'"))blocks.push(n);
        if(n.type==='FunctionDeclaration'&&n.id?.name==='sendCollabDingtalkRaw')functions.push(n);
    });
    assert.deepEqual([blocks.length,functions.length],[1,1]);
    const {data}=require('../../fixtures/collab-extract/flow.json');
    const calls=[],logs=[];
    const record=data.submitSuccess.rows.collab_requests[0];
    const context={
        id:record.id,userId:19,userName:'fixture-dev',
        isNotifyAdminOnSubmitEnabled:async()=>true,
        dbGetAsync:async sql=>{
            assert.match(sql,/WHERE role = 'admin' AND status = 'active' AND phone IS NOT NULL AND phone != ''\s+ORDER BY created_at ASC LIMIT 1/);
            return {id:data.notifyTarget.userId,phone:'fixture196',dingtalk_user_id:data.notifyTarget.lookup};
        },
        getCollabWithDbName:async id=>{assert.equal(id,record.id);return {...record,target_db_name:'Fixture external'};},
        readSystemConfig:async key=>key==='platform_base_url'?'https://fixture.invalid':key,
        insertCollabLog:(...args)=>logs.push(args),
        dingtalkNotify:{
            buildCollabSubmittedCard:require('../../../utils/dingtalk-notify').buildCollabSubmittedCard,
            getAccessToken:async()=>'test-only',
            sendMarkdownToUser:async(...args)=>{calls.push(args);return {errcode:0,processQueryKey:'test-only'};}
        },
        logger:{info(){},warn(message){throw Error(message);}}
    };
    await require('node:vm').runInNewContext(get(text,functions[0])+'\n('+get(text,blocks[0])+')()',context,
        {timeout:2000,codeGeneration:{strings:false,wasm:false}});
    const snapshot=JSON.parse(JSON.stringify({calls,logs}));
    assert.equal(calls.length,1);
    assert.deepEqual(snapshot.calls[0][2],[data.notifyTarget.lookup],'通知只能发给该合成管理员');
    assert.equal(snapshot.calls[0][3],'协作单已提交 · '+record.requester_dept);
    assert(snapshot.calls[0][4].includes('Data_Collab.html?id='+record.id));
    assert.deepEqual(snapshot.logs,[[record.id,'NOTIFY_ADMIN_SUBMIT',19,'fixture-dev',null]]);
    return snapshot;
}
// 用不监听端口的 Express Router 执行真实的三条注册语句。认证位置只在
// 这个单元用例里注入显式错误，以区分 HTTP 解码错误无法区分的两种传播顺序。
async function errorBoundary(src,active){
    const express=require('express'), multer=require('multer');
    const app=express.Router();
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'c196-errors-'));
    try{
        const fail=(req,res,next)=>next(new Error('不支持的测试输入'));
        const never=()=>{throw Error('不应进入业务处理器')};
        const deps=Object.fromEntries(knownDeps.map(k=>[k,never]));
        Object.assign(deps,{UPLOAD_DIR:dir,mcProbeLib:null,authenticateToken:fail});
        const collab=active?require(path.join(L.wbs,api))(deps):null;
        const selected=parse(src).body.filter(n=>{
            const c=n.expression;
            if(c?.type!=='CallExpression'||c.callee.object?.name!=='app')return false;
            const a=c.arguments[0];
            if(a?.params?.length===4&&get(src,a).includes("startsWith('文件名为空')"))return true;
            if(active)return a?.object?.name==='collab';
            return (c.callee.property.name==='get'&&a?.value==='/api/collab/requests')||
                (c.callee.property.name==='delete'&&a?.value==='/api/collab/attachments/:attId');
        });
        assert.equal(selected.length,3);
        require('node:vm').runInNewContext(selected.map(n=>get(src,n)).join('\n'),
            {app,multer,collab,authenticateToken:fail,requireNonViewer:never},
            {timeout:2000,codeGeneration:{strings:false,wasm:false}});
        const run=(method,url)=>new Promise((resolve,reject)=>{
            const timer=setTimeout(()=>reject(Error('错误传播未完成')),3000);
            const done=o=>{clearTimeout(timer);resolve(o)};
            app.handle({method,url,headers:{}},{
                status(n){this.code=n;return this;},
                json(body){done([this.code,body.error]);}
            },err=>done(['next',err?.message]));
        });
        const rows=[await run('GET','/api/collab/requests'),await run('DELETE','/api/collab/attachments/1')];
        assert.deepEqual(rows,[[400,'不支持的测试输入'],['next','不支持的测试输入']],'前路由经原错误层，后路由继续向后传错');
        return rows;
    }finally{
        if(fs.existsSync(path.join(dir,'collab')))fs.rmdirSync(path.join(dir,'collab'));
        fs.rmdirSync(dir);
    }
}
async function main(){
    const stage=process.argv[2];
    assert(['J1','J2','J3','Z1'].includes(stage));
    assert(process.argv.length===3 || (stage==='Z1' && process.argv.length===5 && process.argv[3]==='--base'));
    const paths=[api,shared,server,...(withSchema(stage)?[schema]:[])];
    const files=Object.fromEntries(paths.map(f=>[f,read(f)]));
    const disk=()=>paths.map(f=>sha(fs.readFileSync(path.join(L.wbs,f))));
    const before=disk();
    const stats=check(stage,files);
    if(withSchema(stage))await schemaChecks.exercise(files[server],files[schema]);
    const actual=await notification(files[api]);
    assert.deepEqual(await errorBoundary(files[server],stage!=='J1'),await errorBoundary(original,false),'错误层真实传播与基线一致');
    assert.deepEqual(actual,await notification(original),'通知接收人、标题、完整卡片及业务参数');
    const raw=fs.readFileSync(path.join(L.wbs,server));
    const eol=raw.includes(Buffer.from('\r\n'))?'\r\n':'\n';
    for(const c of chunks.filter(c=>['S45','S50'].includes(c.id))){
        const needle=Buffer.from(c.body.replace(/\n/g,eol));
        assert(raw.includes(needle),c.id+' 原地段字节');
    }
    smoke(files);
    mutation(files,stage);
    assert.deepEqual(disk(),before,'被测源码哈希未变化');
    console.log('PASS',stage,'segments',chunks.length,stats,'deps',knownDeps.length,'routes 31+1','hashes',before);
}
if(require.main===module)main().catch(e=>{ console.error(e.stack?.slice(0,1200));process.exitCode=1; });
module.exports={check,analyze};

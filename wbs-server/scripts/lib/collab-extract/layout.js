'use strict';
// 切割只能取指定提交的源码；不读取运行中的模块或当前工作区中的旧声明作期望值。
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const espree = require('espree');
const schemaLayout = require('./schema-layout');

const root = path.resolve(__dirname,'../../../..');
const wbs = path.join(root,'wbs-server');
const plan = require('../../fixtures/collab-extract/segments.json');
const server = 'server.js', shared = 'utils/collab-shared.js', api = 'routes/data-collab/index.js';
const deps = [
    'dingtalkNotify', 'collabSubmitHelpers', 'SUBMIT_PASSTHRU_CODES', 'UPLOAD_DIR', 'logger',
    'isReadonlyLeaderId', 'requireCollabQualityDualCheckSchemaReady', 'dbRunAsync', 'dbGetAsync',
    'dbAllAsync', 'mcProbeLib', 'db', 'decryptPassword', 'getMssqlPool', 'getMysqlPool',
    'authenticateToken', 'requireAdmin', 'requirePublisherOrAdmin', 'requireNonViewer',
    'requireExporterOrNonViewer', 'readSystemConfig', 'isNotifyAdminOnSubmitEnabled'
];
const exports7 = ['COLLAB_REQUESTER_DEPTS','maskPhone','COLLAB_ATTACHMENT_RULES','COLLAB_ALLOWED_EXTS_UNION',
    'normalizeAttachmentExt','COLLAB_CHAT_ADMIN_ID','addRealChatMember'];
const parse = text => espree.parse(text,{ecmaVersion:'latest',sourceType:'script',range:true,loc:true,tokens:true});
const sha = text => createHash('sha256').update(text).digest('hex');
const lf = raw => raw.replace(/\r\n/g,'\n');
const git = (...args) => cp.execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true,maxBuffer:16000000});
// 换主干时可指定验收基准。仍须通过原 63 段哨兵及整个 server.js 的原文摘要。
const base = process.argv[3]==='--base' ? process.argv[4] : plan.commit;
assert.match(base,/^[a-f0-9]{40}$/);
const original = lf(git('show',base+':wbs-server/server.js'));
const read = file => lf(fs.readFileSync(path.join(wbs,file),'utf8'));

function locate(text,manifest=plan) {
    const lines = text.replace(/\n$/,'').split('\n');
    const positions = new Map(), used = new Set(), expected = new Set();
    lines.forEach((line,i)=>{
        if(!positions.has(line))positions.set(line,[]);
        positions.get(line).push(i+1);
    });
    function position(anchor) {
        const matches=positions.get(anchor.text)||[];
        assert(anchor.text.trim() && matches.length===1,'首尾哨兵整行唯一');
        const line=matches[0]+anchor.offset;
        assert.equal(lines[line-1],anchor.edge,'哨兵边界原文');
        return line;
    }
    const required=[[1,41],[323,357],[359,386],[401,421],[713,728],[1733,2126],[2129,2476],[2478,2491],
        [4084,4096],[10166,17246],[17831,17910]];
    for(const [a,b] of required)for(let i=a;i<=b;i++)expected.add(i);
    const chunks=manifest.segments.map(seg=>{
        const {source}=seg;
        assert.equal(source.commit,plan.commit);
        const start=position(source.first), end=position(source.last);
        assert(start<=end && seg.where && seg.allowed && seg.verify);
        for(let i=start;i<=end;i++){
            assert(!used.has(i),'分段不得重叠');
            used.add(i);
        }
        const body=lines.slice(start-1,end).join('\n');
        assert.equal(sha(body),source.lfSha256,seg.id+' 原文摘要');
        return {...seg,start,end,body};
    });
    for(const t of parse(text).tokens){
        if(t.type==='Identifier'&&exports7.includes(t.value))expected.add(t.loc.start.line);
    }
    assert.deepEqual(used,expected,'所有涉及行恰好归属一段');
    assert.equal(chunks.length,63);
    assert.equal(new Set(chunks.map(s=>s.id)).size,63);
    assert.equal(chunks.find(s=>s.id==='S45').end,10631);
    assert.equal(chunks.find(s=>s.id==='S46').start,10632);
    assert.equal(new Set(manifest.connectors.map(c=>position(c.anchor))).size,15);
    assert.equal(sha(text),plan.serverLF,'基线文件哈希');
    return chunks;
}

// 不平移任何行。只改有实际注册的行首，模板和注释保留。
function routeBody(seg) {
    const matched=[];
    const body=seg.body.replace(/^app\.(get|post|put|delete)\('(\/api\/collab\/[^']+)'/gm,(raw,m,p)=>{
        matched.push(m.toUpperCase()+' '+p);
        const late=m==='delete'&&p==='/api/collab/attachments/:attId';
        return (late?'routerAfterErr':'router')+raw.slice(3);
    });
    assert.deepEqual(matched,seg.routes,seg.id+' 路由锚点');
    return body;
}

function list(names,indent='    '){
    const rows=[];
    for(let i=0;i<names.length;i+=4)rows.push(indent+names.slice(i,i+4).join(', '));
    return rows.join(',\n');
}
function build(stage) {
    if(stage==='Z1'){
        const j3=build('J3');
        // 125 L-1。J3 后版本助手与校验断言的最后两个调用也已迁出。
        const lines=j3[server].split('\n');
        for(const pattern of [
            /^const collabVersioning = require\('\.\/utils\/collab-attachment-versioning'\);$/,
            /^\/\/ C1（数据协作接入外部源 G1）：sql_validation_status /,
            /^const \{ assertSqlValidationStatus, VALIDATION_MODES \} = require\('\.\/utils\/collab-validation-status'\);$/,
            /^\/\/ C2a（数据协作接入外部源）：外部源判定 /,
            /^    isRegisteredExternalSource,$/,
            /^    externalSourceSqlFilter,$/
        ]){
            const matches=lines.flatMap((s,i)=>s && pattern.test(s)?[i]:[]);
            assert.equal(matches.length,1,'待清理引入或注释应唯一 '+pattern);
            lines[matches[0]]=null;
        }
        return {...j3,[server]:lines.filter(x=>x!==null).join('\n')};
    }
    if(stage==='J3'){
        const j2=build('J2');
        const generated=schemaLayout.compose(locate(original),j2[server]);
        return {...j2,[server]:generated.entry,[schemaLayout.file]:generated.schema};
    }
    assert(['J1','J2'].includes(stage));
    const segs=locate(original), active=stage==='J2';
    const sharedParts=segs.filter(s=>s.target==='wbs-server/'+shared);
    const routeParts=segs.filter(s=>s.target==='wbs-server/'+api);
    const names=exports7.filter(s=>!active||s!=='COLLAB_ATTACHMENT_RULES');
    const common=[
        '// 数据协作与平台共用。业务原文保留原缩进，多行模板内部不得改写。',
        "const path = require('path');",
        "const { ARCHIVE_EXTS, ARCHIVE_SIZE_BY_EXT, ARCHIVE_MAX_SIZE } = require('./attachment-archive');",
        '',...sharedParts.map(p=>p.body),
        'module.exports = {',list(exports7),'};',''
    ].join('\n');
    const routes=[
        '// #196 保留完整路径与原注册顺序。错误中间件留在两个挂载点之间。',
        "const express = require('express');",
        "const multer = require('multer');",
        "const fs = require('fs');",
        "const path = require('path');",
        "const { formatNotifyReadTime } = require('../../utils/notify-read-time');",
        "const collabVersioning = require('../../utils/collab-attachment-versioning');",
        "const { isArchiveExt } = require('../../utils/attachment-archive');",
        "const { assertSqlValidationStatus, VALIDATION_MODES } = require('../../utils/collab-validation-status');",
        'const {','    EXTERNAL_DB_CONNECTION_TYPE, DB_CONNECTION_TYPES_RELATIONAL,',
        '    isRegisteredExternalSource, externalSourceSqlFilter',"} = require('../../utils/collab-external-sources');",
        'const {',list(exports7),"} = require('../../utils/collab-shared');",'',
        'module.exports = function createDataCollab(deps) {',
        '    const {',list(deps,'        '),'    } = deps;',
        '    const router = express.Router();',
        '    const routerAfterErr = express.Router();','',
        ...routeParts.map(routeBody),
        '    return { router, routerAfterErr };','};',''
    ].join('\n');
    const lines=original.split('\n');
    for(const seg of [...sharedParts,...(active?routeParts:[])].sort((x,y)=>y.start-x.start)){
        const at=[];
        if(active&&seg.id==='S42')at.push('const collab = createDataCollab({',list(deps),'});','');
        if(active&&seg.id==='S47')at.push('app.use(collab.router);','');
        if(active&&seg.id==='S51')at.push('app.use(collab.routerAfterErr);','');
        lines.splice(seg.start-1,seg.end-seg.start+1,...at);
    }
    const line=lines.findIndex(l=>l.includes("= require('./utils/attachment-archive');"));
    assert(line>=0);
    lines.splice(line,1,"const { isArchiveExt } = require('./utils/attachment-archive');",
        'const {',list(names),"} = require('./utils/collab-shared');",
        ...(active?["const createDataCollab = require('./routes/data-collab');"]:[]));
    return {[shared]:common,[api]:routes,[server]:lines.join('\n')};
}
function generate(stage){
    assert(['J1','J2','J3','Z1'].includes(stage));
    const out=build(stage);
    const before=stage==='J1'?{[server]:original}:build({J2:'J1',J3:'J2',Z1:'J3'}[stage]);
    for(const file of Object.keys(out)){
        if(Object.hasOwn(before,file))assert.equal(sha(read(file)),sha(before[file]),file+' 有非预期修改，拒绝覆盖');
        else assert(!fs.existsSync(path.join(wbs,file)),file+' 已存在');
        parse(out[file]);
    }
    const raw=fs.readFileSync(path.join(wbs,server),'utf8');
    const eol=raw.includes('\r\n')?'\r\n':'\n';
    for(const [file,source] of Object.entries(out).sort(([a],[b])=>Number(a===server)-Number(b===server))){
        if(before[file]===source)continue;
        const p=path.join(wbs,file);
        fs.mkdirSync(path.dirname(p),{recursive:true});
        fs.writeFileSync(p,source.replace(/\n/g,eol),{flag:file===server?'w':'wx'});
        console.log(stage,file,source.split('\n').length-1,sha(source));
    }
}
if(require.main===module){
    assert.equal(process.argv.length,4);
    assert.equal(process.argv[2],'--generate');
    generate(process.argv[3]);
}
module.exports={root,wbs,server,shared,api,plan,original,parse,sha,read,locate,build,deps,exports7};

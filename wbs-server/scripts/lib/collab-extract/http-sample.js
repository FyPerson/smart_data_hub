'use strict';
// 原端点、全局错误层和三类上传的边界样本。命令无参数时只读基线。
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const espree = require('espree');
const { fixtures, read, isolated, hash, seed, finish } = require('./isolated');
const root=path.resolve(__dirname,'../../../..');
const git=(...args)=>cp.execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true,maxBuffer:8*1024*1024}).replace(/\r\n/g,'\n').trimEnd();
const baseline=git('show',seed.commit+':wbs-server/server.js');
const current=fs.readFileSync(path.join(root,'wbs-server/server.js'),'utf8').replace(/\r\n/g,'\n').trimEnd();
const statements=s=>espree.parse(s,{ecmaVersion:'latest',range:true}).body
    .filter(x=>x.type==='ExpressionStatement' && x.expression.type==='CallExpression').map(x=>x.expression);
const registrations=statements(baseline).filter(x=>x.callee.object?.name==='app' && x.arguments[0]?.value?.startsWith?.('/api/collab/'));
assert.equal(registrations.length,32);

function prefixes() {
    // 两个非协作上传包装器自行处理错误。另对原 17106 中间件做具名调用，
    // 直接用生产函数的原文，验证它对非协作路径的两个前缀仍然生效。
    const matches=statements(current).filter(x=>x.callee.object?.name==='app' && x.callee.property?.name==='use'
        && x.arguments[0]?.params?.length===4 && current.slice(...x.range).includes("startsWith('文件名为空')"));
    assert.equal(matches.length,1);
    const code=current.slice(...matches[0].arguments[0].range);
    const mw=vm.runInNewContext('('+code+')',{multer:require('multer')},{timeout:2000,codeGeneration:{strings:false,wasm:false}});
    return ['文件名为空或包含非法字符','不支持的扩展名 .invalid'].map(message=>{
        const response={};
        const res={status(n){response.status=n;return this},json(b){response.body=b}};
        mw(new Error(message),{path:'/api/issues/7/attachments'},res,()=>assert.fail('不应下传前缀错误'));
        assert.equal(response.status,400);
        assert.equal(response.body.error,message);
        return response;
    });
}

function form(count,name,type) {
    const data=new FormData();
    if(type)data.append('attachment_type',type);
    for(let i=0;i<count;i++)data.append('files',new Blob(['C196']),'file'+i+name);
    return data;
}

// 流式发送，避免把 200 MiB 的错误样本整体驻留内存。
function multipart(name,size) {
    const boundary='----C196boundary';
    const head=Buffer.from('--'+boundary+'\r\nContent-Disposition: form-data; name="files"; filename="'+name+'"\r\nContent-Type: application/octet-stream\r\n\r\n');
    const end=Buffer.from('\r\n--'+boundary+'--\r\n');
    async function* stream(){
        yield head;
        const bytes=Buffer.alloc(128*1024,65);
        for(let todo=size;todo>0;todo-=bytes.length)yield bytes.subarray(0,Math.min(bytes.length,todo));
        yield end;
    }
    return [stream(),{'Content-Type':'multipart/form-data; boundary='+boundary,'Content-Length':String(size+head.length+end.length)}];
}

async function collect(c) {
    const {tokens,db,request}=c;
    const routes=[],edge={},uploads={};
    for(const x of registrations){
        const url=x.arguments[0].value,method=x.callee.property.name.toUpperCase();
        const r=await request(method,url.replace(/:\w+/g,'999999999'));
        assert.equal(r.status,401,url);
        routes.push({url,method,...r});
    }
    const r='/api/collab/requests',u=r+'/1/attachments',del='/api/collab/attachments/1';
    const missing='/api/collab/not-here/10';
    for(const [key,url,method] of [['list',u,'POST'],['delete',del,'DELETE'],['absent',missing,'DELETE']]){
        edge[key]=await request('OPTIONS',url,null,null,{'Origin':'http://example.invalid','Access-Control-Request-Method':method});
    }
    for(const [key,m,url,t] of [['head','HEAD',r],['case','GET',r.toUpperCase()],['slash','GET',r+'/'],
        ['delCase','DELETE',del.toUpperCase()],['delSlash','DELETE',del+'/'],['missing','GET',missing],
        ['badToken','DELETE',del,'invalid'],['viewer','DELETE',del,tokens.viewer],['authorizedMiss','DELETE',del,tokens.admin],
        ['beforeDecode','GET',r+'/%ZZ'],['afterDecode','DELETE','/api/collab/attachments/%ZZ']]){
        edge[key]=await request(m,url,t);
    }
    db.exec("INSERT INTO issue_lite(id,title,requester_name,requester_dept,requester_phone,assignee_id,assignee_name,created_by) VALUES(1,'C196','Fixture','C196','test',19,'C196 Developer',1)");
    for(const [k,url,n,max] of [['ordinary',u,5,100],['submit',r+'/1/submit',15,100],
        ['issue','/api/issues/1/attachments',1,100],['lite','/api/issue-lite/1/attachments',1,200]]){
        const post=(...args)=>request('POST',url,tokens.admin,...args);
        const data=uploads[k]={};
        data.size=await post(...multipart('size.txt',max*1024*1024+1));
        data.count=await post(form(n+1,'.txt'));
        data.type=await post(form(1,'.invalid'));
        data.noExt=await post(...multipart('noextension',1));
        // 空文件名会被 multipart 解析器略过，和无扩展名分别取样。
        data.empty=await post(...multipart('',1));
        for(const key of ['size','count','type','noExt'])assert.equal(data[key].status,400,k+'/'+key);
        if(k==='lite'){
            const zip=await post(form(1,'.zip'));
            assert.equal(zip.status,200);
            const row=c.all('SELECT file_name FROM issue_lite_attachments WHERE id=?',zip.body.attachment.id)[0];
            const file=path.join(c.e.dataDir,'uploads',row.file_name);
            assert.equal(hash(fs.readFileSync(file)),hash('C196'));
            data.zip={...zip,sha256:hash(fs.readFileSync(file))};
        }
    }
    assert.match(uploads.ordinary.noExt.body.error,/^文件名为空/);
    assert.match(uploads.ordinary.type.body.error,/^不支持的/);
    const snapshot={routes,edge,uploads,prefixes:prefixes()};
    return JSON.parse(JSON.stringify(snapshot,(key,value)=>typeof value!=='string'?value:value
        .replace(/(^|\/)(\d{13}_\d+_)(?=file0\.zip)/g,'$1<random>_')
        .replace(/\b20\d\d-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d+)?Z?/g,'<time>')));
}
async function main(){
    const record=process.argv[2]==='--record';
    assert.equal(process.argv.length,record?3:2);
    const here=git('rev-parse','HEAD');
    const file='middleware.json',target=path.join(fixtures,file);
    if(record){
        assert.equal(here,seed.commit);
        assert.equal(hash(current),hash(baseline));
        assert(!fs.existsSync(target),'禁止覆盖已采基线');
    }
    const fixture=hash([read('seed.json'),read('source.sql'),...['isolated.js','http-sample.js'].map(n=>fs.readFileSync(path.join(__dirname,n),'utf8').replace(/\r\n/g,'\n'))].join('\0'));
    const data=await isolated('flow',c=>{
        if(record)assert.equal(c.version,here);
        return collect(c);
    });
    if(record)fs.writeFileSync(target,JSON.stringify({commit:here,capturedAt:new Date().toISOString(),fixture,data},null,2)+'\n',{flag:'wx'});
    else {
        const expected=JSON.parse(read(file));
        assert.equal(expected.commit,seed.commit);
        assert.equal(fixture,expected.fixture);
        assert.deepEqual(data,expected.data,'逐请求比较状态和完整响应');
    }
    console.log(record?'RECORDED':'PASS','未登录',data.routes.length,'边界',Object.keys(data.edge).length,'上传',Object.values(data.uploads).reduce((n,o)=>n+Object.keys(o).length,0),'前缀',data.prefixes.length);
}
main().then(()=>finish(0)).catch(e=>{console.error(e.stack?.slice(0,1000));finish(1)});

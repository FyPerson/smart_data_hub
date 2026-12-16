'use strict';
// node wbs-server/scripts/lib/collab-extract/capture.js [--record] new|old|failed|flow
// 默认只读对照。记录模式只允许基线提交上运行，拒绝覆盖之前的样本。
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const {seed, fixtures, read, isolated, hash, finish} = require('./isolated');
const root = path.resolve(__dirname,'../../../..');
const git = (...args)=>cp.execFileSync('git',args,{cwd:root,encoding:'utf8',windowsHide:true,maxBuffer:8*1024*1024}).replace(/\r\n/g,'\n');
const args = process.argv.slice(2);
const record = args[0]==='--record';
if(record)args.shift();
async function main() {
    const kind=args[0];
    assert.equal(args.length,1);
    assert(['new','old','failed','flow'].includes(kind));
    const name=kind+'.json';
    const here=git('rev-parse','HEAD').trim();
    const target=path.join(fixtures,name);
    if(record){
        assert.equal(here,seed.commit);
        assert.equal(hash(git('show',seed.commit+':wbs-server/server.js')),hash(fs.readFileSync(path.join(root,'wbs-server/server.js'),'utf8').replace(/\r\n/g,'\n')));
        assert(!fs.existsSync(target),'禁止覆盖基线');
    }
    const sample = kind==='flow'?require('./flow-sample'):require('./schema-sample');
    const sources = ['isolated.js','capture.js',kind==='flow'?'flow-sample.js':'schema-sample.js'];
    const fixture = hash([read('seed.json'),read('source.sql'),...sources.map(f=>fs.readFileSync(path.join(__dirname,f),'utf8').replace(/\r\n/g,'\n'))].join('\0'));
    const result=await isolated(kind,async c=>{
        if(record)assert.equal(c.version,here,'实例未报告基线提交');
        return sample(c,kind);
    });
    const data=JSON.parse(JSON.stringify(result));
    if(record){
        fs.writeFileSync(target,JSON.stringify({commit:here,capturedAt:new Date().toISOString(),fixture,data},null,2)+'\n',{flag:'wx'});
    }else{
        const ref=JSON.parse(read(name));
        assert.equal(ref.commit,seed.commit);assert.equal(ref.fixture,fixture,'采集器或夹具改变');
        assert.deepEqual(data,ref.data,kind+' 样本不一致');
    }
    console.log(record?'RECORDED':'PASS',kind,here,fixture, data.ordered || Object.keys(data),data.defs?.length ?? '');
}
main().then(()=>finish(0)).catch(e=>{
    if(e.logTail)console.error(String(e.logTail).split('\n').filter(l=>/SQLITE_|no such table|no such column|Uncaught Exception/.test(l)).map(l=>l.slice(0,165)).slice(-8));
    console.error(String(e.stack||e).slice(0,1200));finish(1);
});

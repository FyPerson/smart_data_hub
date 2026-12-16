'use strict';
// 从一次完整测试记录提取每个断言。可读短名仅作索引，等同性比较使用整条归一化标签的摘要。
// --record 只取 C0 的 b(1..40)、a(41)；不把候选的输出当期望值。
const fs=require('node:fs');
const path=require('node:path');
const cp=require('node:child_process');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const root=path.resolve(__dirname,'../../../..');
const fixtures=path.resolve(__dirname,'../../fixtures/collab-extract');
const file=path.join(fixtures,'assertions.json');
const read=f=>fs.readFileSync(f,'utf8').replace(/\r\n/g,'\n');
const baseline=JSON.parse(read(path.join(fixtures,'seed.json'))).commit;
const hash=s=>createHash('sha256').update(s).digest('hex');
const baseCounts=[47,51,403,19,15,12,14,16,21,17,15,14,21,55,49,71,11,147,56,35,49,8,35,78,26,10,12,16,5,0,12,1,0,50,24,312,698,68,24,21,6];

function canonical(s, id, state) {
    // #196 外审 125。只处理 36/37 失败标签中这一条徽章的动态天数。
    // 不匹配其他页面、通过项、其他断言、徽章数量或标签中别处的数字。
    if ((id === 36 || id === 37) && state === 'fail' &&
        s.startsWith('Sys_Iteration：徽章文案不含圆点字符（●/○/•/·）——色点由 ::before 提供 — ')) {
        s = s.replace(/("⚠ 逾期)\d+(天·待派执行人")/, '$1<days>$2');
    }
    // T17、T23 的阈值与串并行估时来自本次单次计时。只归一化这两个具名断言里的毫秒值。
    // 比较符、并发个数、断言结果以及其余文案均保留。
    if (/^T(?:17|23) mutex 锁等待证据：/.test(s)) {
        s=s.replace(/(wall-clock=|≥ |串行预期 |并行预期 )\d+ms/g,'$1<ms>');
    }
    return s.replace(/\b20\d{2}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d+)?Z?/g,'<time>')
        .replace(/(?<!\d)1[67-9]\d{11}(?!\d)/g,'<epoch>')
        .replace(/(粘贴截图_)20\d{6}_\d{6}_\d{3}/g,'$1<timestamp>')
        .replace(/(OA[-_][^/"\s]*?_)20\d{6}(?=_)/g,'$1<ymd>')
        .replace(/(wall-clock=)\d+(?:\.\d+)?ms/g,'$1<ms>')
        .replace(/(https?:\/\/(?:127\.0\.0\.1|localhost):)\d{1,5}\b/g,'$1<port>');
}

function parse(id,name,text) {
    const labels=[],aborts=[],skip=[],shots=[];
    let waiting=null,exception=null;
    let lineNo=0;
    for(const line of text.split('\n')){
        lineNo++;
        if(/^\s*⚠ SKIP |^\s*\[SKIP:/.test(line))skip.push(hash(canonical(line.trim())));
        if(/waiting for locator\(/.test(line))waiting=line.trim().replace(/^- /,'');
        if(/(?:page\.waitForSelector: Timeout|ReferenceError:|TypeError:)/.test(line))exception=line.slice(line.search(/page\.waitForSelector: Timeout|ReferenceError:|TypeError:/));
        const pos=line.match(/^\s*at .*[\\/]scripts[\\/]([^\\/:\s]+\.js):(\d+):(\d+)/);
        if(pos)aborts.push({script:pos[1],line:Number(pos[2]),column:Number(pos[3]),waiting,exception});
        // 视觉脚本只有整次 PASS，同时逐项记录产物名称、清理与控制台检查。
        if(id===32){
            const shot=line.match(/^\s*\[shot\] (.+\.png)（/);
            if(shot)shots.push(shot[1]);
            if(/^(PASS|FAIL)：前端统一/.test(line))labels.push({state:line.startsWith('PASS')?'pass':'fail',label:line,lineNo});
            if(/^\s*(?:\d+ 张 touched 表|console error：|硬失败：)/.test(line))shots.push(line.trim());
            continue;
        }
        if(/^(?:✅ (?:verify-collab-attach-archive：|tokens prepared|fixture created:|fixture cleaned up:|fixtures cleaned up:|全部通过|已把 A 库|测试数据已 setup)|✓ Commit [ABC] .*全部通过)/.test(line))continue;
        if(id===38&&/^\s*✅ (?:端口 Listen 探测通过|\[R4\] 应用 readiness)/.test(line))continue;
        if(/^\s*❌ (?:脚本执行异常|测试失败)/.test(line))continue;
        const m=line.match(/^\s*(✓|✗|✅|❌|\[OK\]|\[FAIL\]|PASS|FAIL)\s+(.+)$/);
        if(!m)continue;
        const state=['✓','✅','[OK]','PASS'].includes(m[1])?'pass':'fail';
        labels.push({state,label:canonical(m[2],id,state),lineNo});
    }
    return {id,name,labels,skip,aborts,shots};
}

function encode(run) {
    const row={id:run.id,name:run.name,code:run.code,aborts:run.aborts,skip:run.skip,shots:run.shots,pass:[],fail:[]};
    run.labels.forEach(({state,label,lineNo},i)=>{
        // 不把实例响应、账号、目录等带入 git。重复标签保留重数，红项锁定输出序号。
        const test=label.match(/^(?:\[?[A-Z]{1,5}[-\d]+[a-z]?|Step \d+|[A-Za-z_]+(?=[:：.]))/);
        const item={key:hash(label),logLine:lineNo};
        if(test)item.test=test[0];
        if(state==='fail')item.position=i+1;
        row[state].push(item);
    });
    return row;
}

function collect(folder,record){
    const groups=record?['b','a']:[''];
    const byId=new Map(),times=[];
    for(const g of groups){
        const d=path.join(folder,g),r=JSON.parse(read(path.join(d,'results.json')));
        if(record)assert.equal(r.commit,baseline);
        for(const x of r.summary){
            assert(Number.isInteger(x.code)&&!x.signal&&!x.err&&x.remaining===0,'异常结束或未清理 '+x.name);
            assert(!byId.has(x.id)&&x.id>=1&&x.id<=41);
            assert(x.log===String(x.id).padStart(2,'0')+'-'+x.name+'.log' && path.basename(x.log)===x.log);
            const raw=read(path.join(d,x.log));
            const parsed=parse(x.id,x.name,raw);
            times.push(x.end);
            const row=encode({...parsed,code:x.code});
            if(record){
                assert.equal(row.pass.length,baseCounts[x.id-1],x.name+' C0 通过行数');
                assert.equal(row.code,[3,16,22,30,33,36,37].includes(x.id)?1:0,x.name+' C0 退出码');
                assert.equal(row.fail.length,({3:1,16:2,36:4,37:10})[x.id]||0,x.name+' C0 失败行数');
                assert.equal(row.aborts.length,({22:1,30:1,33:1,36:1,37:2})[x.id]||0,x.name+' C0 中止');
            }
            byId.set(x.id,row);
        }
    }
    assert.equal(byId.size,41,'脚本清单必须完整');
    return {rows:Array.from(byId.values()).sort((a,b)=>a.id-b.id),lastRun:times.sort().at(-1)};
}

function compare(want,got){
    assert.equal(want.length,41);assert.equal(got.length,41);
    const failures=[];
    for(const [i,x] of want.entries()){
        const y=got[i];
        for(const k of ['id','name','code','pass','fail','skip','aborts','shots']){
            const keys=(r)=>k==='pass'?r.pass.map(a=>a.key).sort():k==='fail'?r.fail.map(a=>[a.position,a.key]):r[k];
            if(JSON.stringify(keys(x))!==JSON.stringify(keys(y))){
                const a=x[k],b=y[k];
                const p=Array.isArray(a)?a.findIndex((v,j)=>JSON.stringify(v)!==JSON.stringify(b[j])):-1;
                failures.push(x.id+' '+x.name+' '+k+' 逐项相等'+(p<0?'':'，首个不同序号 '+(p+1)));
            }
        }
    }
    if(failures.length)throw Error(failures.join('\n'));
}

function mutate(rows){
    const red=(name,fn,pattern)=>{
        const other=structuredClone(rows);fn(other);
        assert.notDeepEqual(other,rows);
        try{compare(rows,other)}catch(e){
            assert.match(e.message,pattern);console.log('验红',name,e.message.split('\n')[0]);return;
        }
        assert.fail(name+' 未报错');
    };
    red('绿转红',a=>{const x=a[0];x.fail.push({...x.pass.shift(),position:1})},/^1 .* pass /);
    red('红项移位',a=>{a[15].fail[0].position++},/^16 .* fail /);
    red('等待对象改变',a=>{a[21].aborts[0].waiting='changed'},/^22 .* aborts /);
    red('抛错行改变',a=>{a[29].aborts[0].line++},/^30 .* aborts /);
    red('红转绿',a=>{a[2].code=0},/^3 .* code /);
    // 锁住 C0 原标签的语义。两脚本内同一标签分别出现一次和两次。
    const label="Sys_Iteration：徽章文案不含圆点字符（●/○/•/·）——色点由 ::before 提供 — 2 个徽章文案带圆点：\"⚠ 逾期97天·待派执行人\" —— 与 base 的 ::before 色点叠成双点";
    const tomorrow=label.replace('逾期97天','逾期98天');
    for(const id of [36,37]){
        const digest=hash(canonical(label,id,'fail'));
        assert.equal(rows[id-1].fail.filter(t=>t.key===digest).length,id===36?1:2);
        assert.equal(hash(canonical(tomorrow,id,'fail')),digest,'隔日只变天数');
        assert.notEqual(canonical(tomorrow,id,'pass'),canonical(label,id,'pass'));
        assert.notEqual(canonical(tomorrow,id-2,'fail'),canonical(label,id-2,'fail'));
        assert.notEqual(canonical(tomorrow.replace('Sys_Iteration','Other'),id,'fail'),
            canonical(label.replace('Sys_Iteration','Other'),id,'fail'));
    }
    red('逾期标签仅改天数外一字',a=>{
        const original=hash(canonical(label,36,'fail'));
        const row=a[35].fail.find(r=>r.key===original);
        row.key=hash(canonical(label.replace('叠成双点','叠成单点'),36,'fail'));
    },/^36 .* fail 逐项相等，首个不同序号 2$/);
}

function main(args){
    const record=args[0]==='--record', pathArg=args[1];
    assert(args.length===2&&(record||args[0]==='--compare'),'用法 --record <C0 runs 根> 或 --compare <单批次目录>');
    const folder=path.resolve(pathArg);
    const {rows,lastRun}=collect(folder,record);
    if(record){
        const head=cp.execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',windowsHide:true}).trim();
        assert.equal(head,baseline);
        assert.deepEqual([rows[21],rows[29],rows[32],rows[35]].map(r=>r.aborts[0].line),[150,161,174,809]);
        assert.equal(rows[31].shots.filter(x=>x.endsWith('.png')).length,28);
        assert.equal(rows[2].skip.length,2);
        fs.writeFileSync(file,JSON.stringify({commit:baseline,capturedAt:lastRun,extractedAt:new Date().toISOString(),
            algorithm:'SHA-256 of complete normalized label, UTF-8. pass and fail arrays preserve duplicates; fail.position is one-based.',rows},
            null,2)+'\n',{flag:'wx'});
    }
    const ref=JSON.parse(read(file));assert.equal(ref.commit,baseline);
    compare(ref.rows,rows);mutate(ref.rows);
    console.log('专项逐项一致',rows.length,'非零退出',rows.filter(x=>x.code).length,...['pass','fail','skip','aborts'].map(k=>k+'='+rows.reduce((n,r)=>n+r[k].length,0)));
}
if(require.main===module)main(process.argv.slice(2));
module.exports={main,collect,compare};

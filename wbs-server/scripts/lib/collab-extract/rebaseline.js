'use strict';
// 合入当天，在本线提交 H 上指定主干 B。只解出受跟踪的程序，不切分支、不读主工作区文件。
// --plan B 执行静态预检。--record B 只跑 B。--compare B 只跑 H，用 B 的证据做期望值。
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const assert = require('node:assert/strict');
const S = require('./suite');
const {collect,compare} = require('./assertions');
const {root,wbs,fixtures,git,read,sha} = S;
const runtime = ['capture.js','isolated.js','schema-sample.js','flow-sample.js','http-sample.js'];
const reference = ['new','old','failed','flow','middleware'].map(k=>k+'.json');
const json = file => JSON.parse(read(file));
const write = (file,data) => fs.writeFileSync(file,JSON.stringify(data,null,2)+'\n',{flag:'wx'});
const gitHash = f => sha(fs.readFileSync(f));
const server = 'wbs-server/server.js';
const fixtureDir = 'wbs-server/scripts/fixtures/collab-extract';
const toolDir = 'wbs-server/scripts/lib/collab-extract';

function environment() {
    const tools = [...runtime,'assertions.js','suite.js','rebaseline.js','snapshot-check.js','layout.js','check.js','schema-check.js','schema-layout.js'];
    const db = fs.statSync(path.join(wbs,'task_pool.db'));
    return {
        node:process.version,platform:process.platform,arch:process.arch,
        lineSource:[db.size,db.mtimeMs],
        fixture:sha(JSON.stringify([...tools.map(n=>read(path.join(__dirname,n))),
            ...['seed.json','source.sql','segments.json','static.json','assertions.json'].map(n=>read(path.join(fixtures,n)))]))
    };
}
function verifyBase(b) {
    assert.match(b,/^[0-9a-f]{40}$/, '须明确指定主干 40 位提交号');
    assert.equal(git('rev-parse','refs/heads/main'),b,'指定版本与 main 不一致');
    const common = git('rev-parse','--path-format=absolute','--git-common-dir');
    assert.equal(git('--git-dir='+common,'rev-parse','HEAD'),b,'主工作区 HEAD 与指定版本不同');
    assert.equal(git('ls-tree','-r','--name-only',b,'--','wbs-server/routes/data-collab'),'', '拒绝以搬迁后的候选为基线');
    const segments = json(path.join(fixtures,'segments.json'));
    const source = cp.execFileSync('git',['show',b+':'+server],{cwd:root,windowsHide:true,encoding:'utf8',maxBuffer:16*1024*1024});
    assert.equal(sha(source.replace(/\r\n/g,'\n')),segments.serverLF,'基准入口原文改变，先审冲突和分段清单');
    return common;
}

// Git 归档不会带上线库、环境文件或工作区里的编辑。只给临时快照添加线身份和两份采集输入。
// 实例按真实 git HEAD 报版本。B 使用主干元数据只读查询，子进程不复用主干索引。
function snapshot(dir,out,commit,b,common,record,prior) {
    const scope = [server,'wbs-server/package.json','wbs-server/package-lock.json','wbs-server/public',
        'wbs-server/routes','wbs-server/utils','wbs-server/scripts','scripts/lines',':(exclude)'+fixtureDir];
    const listing = git('ls-tree','-r','-z',commit,'--',...scope.slice(0,-1)).split('\0').filter(Boolean);
    assert(listing.length);
    for (const row of listing) {
        assert(/^100(?:644|755) blob [a-f0-9]{40}\t/.test(row),'归档只接受普通文件');
        const name = row.slice(row.indexOf('\t')+1);
        assert(!/(?:^|\/)(?:\.git|\.\.|node_modules|[^/]*\.env(?:\.[^/]*)?|[^/]*\.db(?:-[^/]*)?)(?:$|\/)/i.test(name));
    }
    fs.mkdirSync(dir);
    git('archive','--format=tar.gz','--output='+path.join(out,'source.tar.gz'),commit,'--',...scope);
    cp.execFileSync('tar',['-xf','source.tar.gz','-C','source'],{cwd:out,windowsHide:true});
    assert(!fs.existsSync(path.join(dir,'.git')));
    assert.equal(git('rev-parse',commit+':'+server),git('hash-object','--path='+server,path.join(dir,server)));
    const dest = path.join(dir,fixtureDir);
    assert(!fs.existsSync(dest),'不得覆盖原夹具');
    fs.mkdirSync(dest,{recursive:true});
    fs.writeFileSync(path.join(dir,'wbs-server/.sdh-instance'),'collab-extract\n',{flag:'wx'});
    const seed = json(path.join(fixtures,'seed.json'));
    write(path.join(dest,'seed.json'),{...seed,commit:b,baselineTime:git('show','-s','--format=%cI',b)});
    fs.copyFileSync(path.join(fixtures,'source.sql'),path.join(dest,'source.sql'),fs.constants.COPYFILE_EXCL);
    if (record) {
        fs.mkdirSync(path.join(dir,toolDir),{recursive:true});
        for (const n of runtime)
            fs.copyFileSync(path.join(__dirname,n),path.join(dir,toolDir,n),fs.constants.COPYFILE_EXCL);
    } else if (prior) {
        for (const n of reference)
            fs.copyFileSync(path.join(prior,'source',fixtureDir,n),path.join(dest,n),fs.constants.COPYFILE_EXCL);
    }
    for (const n of runtime) assert.equal(read(path.join(dir,toolDir,n)),read(path.join(__dirname,n)),n);
    const env = {GIT_OPTIONAL_LOCKS:'0',GIT_INDEX_FILE:path.join(out,'private-index')};
    if (record) env.GIT_DIR=common;
    const reported = cp.execFileSync('git',['rev-parse','HEAD'],{cwd:dir,env:{...process.env,...env},windowsHide:true,encoding:'utf8'}).trim();
    assert.equal(reported,commit,'快照版本与 Git 提交不一致');
    return env;
}

function withDependencies(dir,run) {
    // scripts/lines/state.js 使用绝对路径加载 sqlite3。只创建本次快照内的临时目录链接。
    const link = path.join(dir,'wbs-server/node_modules'), real = fs.realpathSync(path.join(wbs,'node_modules'));
    fs.symlinkSync(real,link,process.platform==='win32'?'junction':'dir');
    try {
        assert.equal(fs.realpathSync(link),real);
        return run();
    } finally {
        assert(fs.lstatSync(link).isSymbolicLink() && fs.realpathSync(link)===real);
        fs.unlinkSync(link);
    }
}
function checkSnapshot(dir,env) {
    const entries = S.inspect(dir);
    const opts = {...env,SDH_DB_FILE:path.join(wbs,'task_pool.db'),SDH_DATA_DIR:wbs};
    const pre = cp.execFileSync(process.execPath,[path.join(__dirname,'snapshot-check.js')],{
        cwd:dir,env:{...process.env,...opts},encoding:'utf8',windowsHide:true
    });
    console.log(entries.length,'项预检',pre.trim());
    return opts;
}
function digests(out) {
    const files = ['assertions.json','results.json','checks.json',...reference.map(n=>'source/'+fixtureDir+'/'+n)];
    return Object.fromEntries(files.map(n=>[n,gitHash(path.join(out,n))]));
}
function main(args) {
    const [mode,b,flag,label,from,previous] = args;
    const record = mode!=='--compare', plan = mode==='--plan';
    assert(['--plan','--record','--compare'].includes(mode) && flag==='--batch' &&
        (record ? args.length===4 : args.length===6 && from==='--from'),
        '用法 --plan|--record|--compare <B> --batch <新批号> [--from <基准批号>]');
    S.preflight();
    const common = verifyBase(b);
    const h = git('rev-parse','HEAD'), commit = record?b:h, envId = environment();
    const prior = record?null:S.location(previous);
    const guard = () => {
        assert.equal(git('rev-parse','refs/heads/main'),b,'主干已变，禁止复用');
        assert.equal(git('rev-parse','HEAD'),h,'候选已变，禁止混跑');
    };
    if (!plan) {
        assert.equal(git('status','--porcelain','--untracked-files=all'),'','重采须在已提交的干净工作区执行');
        git('merge-base','--is-ancestor',b,h);
    }
    if (!record) {
        const saved = json(path.join(prior,'evidence.json'));
        assert.deepEqual([saved.mode,saved.b,saved.h,saved.environment],['--record',b,h,envId],'基准、候选或夹具不符');
        assert.deepEqual(digests(prior),saved.digests,'基准文件摘要不符');
        assert.deepEqual(collect(prior,false).rows,json(path.join(prior,'assertions.json')).rows,'逐项核对原始日志');
    }
    const out = S.fresh(label), dir = path.join(out,'source');
    const check = S.execute(root,[toolDir+'/check.js','Z1','--base',b],path.join(out,'structure.log'),{});
    assert.equal(check.code,0,'先处理文字或结构冲突');
    const env = snapshot(dir,out,commit,b,common,record,prior);
    withDependencies(dir,()=>{
        const lineEnv = checkSnapshot(dir,env);
        if (plan) return;
        guard();
        S.samples({dir,out,env,record,structure:false});
        guard();
        S.suite({dir,out,commit,env:lineEnv,guard});
    });
    if (plan) {
        const candidate = path.join(out,'candidate'), current = path.join(candidate,'source');
        fs.mkdirSync(candidate);
        const envH = snapshot(current,candidate,h,b,common,false,null);
        withDependencies(current,()=>checkSnapshot(current,envH));
        guard();
        return console.log('仅预检，未采样',b,h);
    }
    guard();
    assert.deepEqual(environment(),envId,'运行环境或来源发生变化');
    const {rows,lastRun} = collect(out,false);
    assert.deepEqual(rows.map(r=>r.name),S.manifest.rows.map(r=>r.name));
    assert(rows.every(r=>r.pass.length+r.fail.length+r.aborts.length>0),'拒绝无断言也无中止记录的入口');
    write(path.join(out,'assertions.json'),{commit,capturedAt:lastRun,rows});
    if (!record) compare(json(path.join(prior,'assertions.json')).rows,rows);
    write(path.join(out,'evidence.json'),{mode,b,h,environment:envId,previous,digests:digests(out)});
    console.log(record?'基准已采，请核对原红及新增差异':'与指定主干逐项一致',b,h);
}
if (require.main===module) main(process.argv.slice(2));
module.exports = {verifyBase,environment,digests};

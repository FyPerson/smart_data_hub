'use strict';
// 只调登记过的原脚本，不提供 URL、脚本路径、额外命令行参数或共享实例入口。
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createHash} = require('node:crypto');
const espree = require('espree');
const root = path.resolve(__dirname, '../../../..');
const wbs = path.join(root, 'wbs-server');
const runs = path.join(root, 'tmp/c196/runs');
const fixtures = path.resolve(__dirname, '../../fixtures/collab-extract');
const read = f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const sha = data => createHash('sha256').update(data).digest('hex');
const git = (...args) => cp.execFileSync('git', args, {cwd:root, windowsHide:true, encoding:'utf8', maxBuffer:32*1024*1024}).trimEnd();
const now = () => new Date().toISOString();
const manifest = JSON.parse(read(path.join(fixtures, 'assertions.json')));
const names = manifest.rows.map((r,i) => { assert.equal(r.id, i+1); return r.name; });
const forbidden = /^(?:test-collab-(?:submit|failed-retention|mysql-smoke)-e2e|verify-collab-delivery-extra)\.js$/;

function preflight() {
    assert.equal(read(path.join(wbs,'.sdh-instance')).trim(), 'collab-extract', '须在协作隔离线运行');
    assert.equal(git('branch', '--show-current'), 'line/collab-extract');
    assert(!Object.keys(process.env).some(k => process.env[k] &&
        /^(?:TEST_(?:BASE_URL|INSTANCE|DB_PATH|JWT_SECRET|TARGET)|SDH_.*|NODE_OPTIONS|SKIP_DUTY_GUARD|G[23]_DEBUG|GIT_DIR|GIT_WORK_TREE)$/i.test(k)),
        '拒绝继承实例地址、调试参数或其他检出');
}
function location(label) {
    assert.match(label, /^[a-z0-9][a-z0-9-]{0,47}$/, '批次只用小写字母、数字和短横线');
    return path.join(runs,label);
}
function fresh(label) {
    const out = location(label);
    fs.mkdirSync(runs, {recursive:true});
    assert(!fs.existsSync(out), '批次已存在，禁止覆盖');
    fs.mkdirSync(out);
    console.log('证据', out);
    return out;
}
function inspect(dir) {
    const scripts = path.join(dir,'wbs-server/scripts');
    assert.equal(read(path.join(scripts,'../.sdh-instance')).trim(),'collab-extract');
    const {MIGRATED} = require(path.join(scripts,'lib/test-isolation-registry.js'));
    assert.equal(names.length,41);
    assert.equal(new Set(names).size,41);
    return names.map((name,i) => {
        assert(/^[a-z0-9-]+\.js$/.test(name) && !forbidden.test(name) &&
            (Object.hasOwn(MIGRATED,name) || name==='test-collab-resume.js'), '未批准的脚本 '+name);
        const source = read(path.join(scripts,name));
        const tokens = espree.tokenize(source,{ecmaVersion:'latest'});
        assert(!tokens.some(t => /(?:localhost|127\.0\.0\.1):3000\b/i.test(t.value)), '拒绝固定服务地址 '+name);
        return {id:i+1, name, sha256:sha(source)};
    });
}
function signature(dir) {
    const entries = ['server.js','utils/collab-shared.js','routes/data-collab/index.js','routes/data-collab/schema.js'];
    return sha(JSON.stringify(entries.map(n => {
        const p = path.join(dir,'wbs-server',n);
        return fs.existsSync(p)?sha(fs.readFileSync(p)):'-';
    })));
}
function clean(s) {
    return (s||'').replace(/\x1b\[[0-9;]+m/g,'').replace(/\b[\w-]{15,}\.[\w-]{10,}\.[\w-]{10,}\b/g,'[JWT]')
        .replace(/(?:\+86)?\b1[3-9]\d{9}\b/g,'[mobile]')
        .replace(/((?:secret|password|token|encryption_key|authorization)["']?\s*[:=]\s*["']?)(?:Bearer\s+)?[^\s"',}]+/ig,'$1[hidden]');
}
function execute(dir,argv,log,env) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(),'c196-'));
    const start = now(), t = performance.now();
    const r = cp.spawnSync(process.execPath,argv,{cwd:dir,windowsHide:true,encoding:'utf8',
        env:{...process.env,...env,TMP:home,TEMP:home,TMPDIR:home},maxBuffer:64*1024*1024});
    const ms = Math.round(performance.now()-t);
    const output = clean(r.stdout)+'\n--- STDERR ---\n'+clean(r.stderr);
    fs.writeFileSync(log,output,{flag:'wx'});
    const remaining = fs.readdirSync(home).length;
    if (!remaining) fs.rmdirSync(home);
    const result = {cmd:'node '+argv.join(' '),start,end:now(),ms,code:r.status,signal:r.signal,err:r.error?.code,
        remaining,privateTemp:remaining?home:undefined,log:path.basename(log)};
    console.log(path.basename(log), 'exit='+r.status,ms+'ms',remaining?'私有临时目录有残留':'');
    assert(!r.error && !r.signal && !remaining && (r.status===0 || r.status===1) &&
        !/TI_(?:BAD|SOURCE|IDENTITY|INSTANCE|ENV_FILE|PID)|TE_BAD_VALUE|TE_BAD_INSTANCE|TE_NOT_TEST|LINE_DEPS_MISMATCH/.test(r.stderr||''),
        '进程、隔离或清理异常，查看 '+log);
    return result;
}
function samples({dir=root,out,env={},record=false,structure=true}) {
    const prefix = 'wbs-server/scripts/lib/collab-extract/';
    const flag = record?['--record']:[];
    const checks = [
        ...(structure?[[prefix+'check.js','Z1']]:[]),
        ...['new','old','failed','flow'].map(kind => [prefix+'capture.js',...flag,kind]),
        [prefix+'http-sample.js',...flag]
    ];
    const results = [];
    for (const args of checks) {
        const label = args[0].endsWith('capture.js')?args.at(-1):path.basename(args[0],'.js');
        const r = execute(dir,args,path.join(out,label+'.log'),env);
        results.push(r);
        fs.writeFileSync(path.join(out,'checks.json'),JSON.stringify(results,null,2)+'\n');
        assert.equal(r.code,0,label+' 对照失败，详见 '+r.log);
    }
}
function suite({dir=root, out, env={}, commit=git('rev-parse','HEAD'), guard=()=>{}}) {
    const entries = inspect(dir);
    const head = git('rev-parse','HEAD'), tree = signature(dir);
    const summary = [], stamp = {commit,head,capturedAt:now(),node:process.version,tree,batch:path.basename(out),summary};
    const check = () => {
        guard();
        assert.equal(git('rev-parse','HEAD'),head,'执行期间 HEAD 改变');
        assert.equal(signature(dir),tree,'执行期间业务文件改变');
    };
    for (const x of entries) {
        check();
        const args = ['wbs-server/scripts/'+x.name];
        assert.equal(sha(read(path.join(dir,args[0]))),x.sha256,'执行期间脚本改变');
        if (x.name==='test-unify-visual-playwright.js') {
            const dest = path.join(out,'shots'), base = path.join(dir,'wbs-server/scripts/unify-baseline');
            assert(!fs.existsSync(dest));
            const arg = path.relative(base,dest).replaceAll('\\','/');
            assert.equal(path.join(base,arg),dest);
            args.push('--shot',arg);
        }
        const log = String(x.id).padStart(2,'0')+'-'+x.name+'.log';
        summary.push({...x,...execute(dir,args,path.join(out,log),env)});
        fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(stamp,null,2)+'\n');
    }
    check();
    console.log('已跑',summary.length,'非零退出',summary.filter(x=>x.code!==0).map(x=>x.id).join(',')||'无',
        '合计 ms',summary.reduce((t,x)=>t+x.ms,0));
}
module.exports = {preflight,fresh,location,manifest,inspect,execute,samples,suite,git,root,wbs,fixtures,sha,read};

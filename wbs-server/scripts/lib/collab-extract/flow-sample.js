'use strict';
// 所有记录、文件和通知均属于独立合成实例，不读取其他库。
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { encryptWithKey, ISOLATED_ENCRYPTION_KEY } = require('../../../utils/aes-password');
const { hash, waitFor } = require('./isolated');

function upload(files, type) {
    const data = new FormData();
    if(type)data.append('attachment_type',type);
    for(const [name,body] of files)data.append('files',new Blob([body]),name);
    return data;
}

function rowsFor(c,id) {
    const result = {};
    for(const table of ['collab_requests','collab_operation_logs','collab_attachments','collab_dev_plan_items','collab_quality_record','collab_return_record']) {
        const key = table === 'collab_requests'?'id':'collab_request_id';
        result[table]=c.all('SELECT * FROM '+table+' WHERE '+key+'=? ORDER BY id',id);
    }
    return result;
}

function filesAt(root) {
    const files=[];
    function walk(dir){
        for(const f of fs.readdirSync(dir,{withFileTypes:true})){
            const full=path.join(dir,f.name);
            assert(!f.isSymbolicLink());
            if(f.isDirectory())walk(full);
            else {
                const bytes=fs.readFileSync(full);
                files.push({path:path.relative(root,full).replaceAll('\\','/'),size:bytes.length,sha256:hash(bytes)});
            }
        }
    }
    walk(root);
    return files.sort((a,b)=>a.path.localeCompare(b.path));
}

function notifications(c) {
    const file=path.join(c.e.dataDir,'external-calls.jsonl');
    return !fs.existsSync(file)?[]:fs.readFileSync(file,'utf8').trim().split(/\r?\n/).filter(Boolean).map(l=>JSON.parse(l));
}

function normalize(value){
    return JSON.parse(JSON.stringify(value,(key,v)=>{
        if(typeof v!=='string')return v;
        if((key.endsWith('_at')||key==='at') && /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d+)?Z?$/.test(v))return '<time>';
        return v.replace(/(OA-C196[A-Z]+_)\d{8}(?=_)/g,'$1<date>')
            .replace(/\b20\d\d-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d+)?Z?/g,x=>x.startsWith('2030-12-31')?x:'<time>');
    }));
}

async function sample(c) {
    const {db,request,tokens,all}=c;
    const base='/api/collab/requests',root=path.join(c.e.dataDir,'uploads','collab');
    const result={};
    const paths=new Map();
    async function record(name,id,response,ops){
        await waitFor(()=>ops.every(op=>all('SELECT id FROM collab_operation_logs WHERE collab_request_id=? AND operation_type=?',id,op).length),name+' 写入 '+ops.join(','));
        const snap=()=>({response,rows:rowsFor(c,id),files:filesAt(root),external:notifications(c)});
        const before=snap();await sleep(250);const s=snap();
        assert.deepEqual(s,before,name+' 取样前异步结果稳定');
        assert.equal(s.rows.collab_requests.length,1);
        for(const [table,rows] of Object.entries(s.rows)) for(const row of rows) {
            assert.equal(table==='collab_requests'?row.id:row.collab_request_id,id);
        }
        for(const a of s.rows.collab_attachments){
            const p=a.file_name.replace(/^collab\//,'');
            assert(s.files.some(f=>f.path===p),'附件行对应文件');
            paths.set(a.id,p);
        }
        // 多个独立回调可能以不同顺序取得自增行号。先按业务阶段校验因果顺序，
        // 再给操作日志使用跨快照稳定的身份。其他表的自增号与全部外键仍逐个比较。
        const stable=normalize(s);
        const logs=stable.rows.collab_operation_logs;
        const kinds=logs.map(row=>row.operation_type);
        assert.equal(kinds[0],'CREATE');
        if(kinds.length>1)assert.equal(kinds[1],'ASSIGNED');
        if(kinds.length>2)assert.equal(kinds[2],'SUBMIT_ATTEMPT');
        if(name==='authorizedDelete')assert.equal(kinds.at(-1),'ATTACH_DELETE');
        const seen=new Map();
        for(const row of logs){
            const k=JSON.stringify([row.collab_request_id,row.operation_type,row.operator_id,row.reason]);
            const ordinal=(seen.get(k)||0)+1;
            seen.set(k,ordinal);
            row.id='log-'+hash(k).slice(0,16)+'-'+ordinal;
        }
        logs.sort((a,b)=>a.id.localeCompare(b.id));
        assert.equal(new Set(logs.map(l=>l.id)).size,logs.length);
        result[name]=stable;
        return s;
    }
    async function open(name,source){
        const body={oa_request_no:'OA-C196'+name.toUpperCase(),requester_dept:'市场营销部',requester_name:'Fixture',description:'C196 '+name,deadline:'2030-12-31 18:00:00',contact_person_id:3,target_db_connection_id:source};
        const r=await request('POST',base,tokens.admin,body);
        assert.equal(r.status,200,JSON.stringify(r.body));
        const id=r.body.id;
        const created=await record(name+'Create',id,r,['CREATE']);
        assert.equal(created.rows.collab_requests[0].status,'PENDING_ASSIGN');
        const a=await request('POST',base+'/'+id+'/assign',tokens.contact,{developer_id:19});
        assert.equal(a.status,200,JSON.stringify(a.body));
        const assigned=await record(name+'Assign',id,a,['ASSIGNED']);
        assert.equal(assigned.rows.collab_requests[0].developer_id,19);
        assert.equal(assigned.rows.collab_requests[0].status,'PENDING');
        return id;
    }
    const id=await open('ok',1);
    assert.equal(notifications(c).length,0);
    // 固定一个有资格的合成管理员，保留真实服务查询和异步通知流程。只写临时库。
    const phone='fixture196';
    db.prepare('UPDATE users SET phone=? WHERE id=1').run(phone);
    db.prepare("INSERT OR REPLACE INTO system_configs(config_key,config_value_encrypted) VALUES(?,?)")
        .run('collab_notify_admin_on_submit',encryptWithKey(ISOLATED_ENCRYPTION_KEY,'on'));
    const batch=()=>upload([['data.xlsx','SYNTHETIC C196 DATA'],['script.sql','SELECT 1'],['extra.zip','C196 EXTRA']]);
    const sent=await request('POST',base+'/'+id+'/submit',tokens.dev,batch());
    assert.equal(sent.status,200,JSON.stringify(sent.body));
    assert.equal(sent.body.sql_validation_status,'external_skipped');
    assert.equal(sent.body.current_status,'DONE');
    const ok=await record('submitSuccess',id,sent,['SMOKE_SKIPPED_EXTERNAL','NOTIFY_ADMIN_SUBMIT','QUALITY_RECORD']);
    assert.equal(ok.rows.collab_quality_record.length,1);
    assert.equal(ok.rows.collab_attachments.length,3);
    assert.equal(ok.files.length,3);
    assert.equal(ok.rows.collab_requests[0].submission_version,1);
    const expected='sdh-stub-user-'+createHash('sha1').update(phone).digest('hex').slice(0,8);
    const recipients=all("SELECT id,dingtalk_user_id FROM users WHERE role='admin' AND status='active' AND phone IS NOT NULL AND phone<>'' ORDER BY created_at LIMIT 1");
    assert.equal(recipients.length,1);
    assert.equal(recipients[0].id,1);
    assert.equal(recipients[0].dingtalk_user_id,expected,'被通知账号来自指定手机号的替身反查');
    const messages=ok.external.filter(x=>x.api.endsWith('/batchSend'));
    assert.equal(messages.length,1);
    assert.equal(messages[0].params.body.msgKey,'sampleMarkdown');
    assert.equal(messages[0].params.body.userIds,'[1 items]');
    result.notifyTarget={userId:recipients[0].id,lookup:expected};

    // 只登记临时实例内的合成来源，真实连接由服务自身的外部调用隔离层拒绝。
    const conn=await request('POST','/api/db-connections',tokens.admin,{
        name:'C196 synthetic',type:'sqlserver',host:'disabled.invalid',port:1,database:'fixture',
        username:'fixture',password:randomUUID(),connection_type:'source',source_system_code:'C196_TEST'
    });
    assert.equal(conn.status,200,JSON.stringify(conn.body));
    const failed=await open('fail',conn.body.id);
    const failRes=await request('POST',base+'/'+failed+'/submit',tokens.dev,batch());
    assert.equal(failRes.status,500,'隔离实例拒绝关系库');
    assert.match(failRes.body.error,/业务库连接失败/);
    const bad=await record('submitFailure',failed,failRes,['SUBMIT_VALIDATION_FAILED','NOTIFY_ADMIN_SUBMIT']);
    assert.equal(bad.rows.collab_requests[0].status,'SUBMITTED');
    assert.equal(bad.rows.collab_requests[0].sql_validation_status,'failed');
    assert.equal(bad.rows.collab_requests[0].submission_version,0);
    assert.equal(bad.rows.collab_attachments.length,0);
    assert.deepEqual(bad.files,ok.files);
    assert.equal(bad.external.filter(x=>x.api.endsWith('/batchSend')).length,2);

    const extra=ok.rows.collab_attachments.find(a=>a.attachment_type==='result_extra');
    const file=path.join(root,paths.get(extra.id));
    assert.equal(hash(fs.readFileSync(file)),hash('C196 EXTRA'));
    const deleted=await request('DELETE','/api/collab/attachments/'+extra.id,tokens.dev);
    assert.equal(deleted.status,200);
    const final=await record('authorizedDelete',id,deleted,['ATTACH_DELETE']);
    assert(!fs.existsSync(file),'DELETE 实际物理文件消失');
    assert.equal(all('SELECT id FROM collab_attachments WHERE id=?',extra.id).length,0);
    assert.deepEqual(final.files,ok.files.filter(f=>f.path!==paths.get(extra.id)));
    assert.equal(final.rows.collab_operation_logs.filter(l=>l.operation_type==='ATTACH_DELETE'&&l.operator_id===19).length,1);
    assert.deepEqual(final.external,bad.external);
    return result;
}
module.exports=sample;

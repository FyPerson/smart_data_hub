'use strict';
const assert = require('node:assert/strict');
const { waitFor } = require('./isolated');

function objects(all) {
    const defs = all("SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name");
    const tables = defs.filter(d => d.type === 'table');
    assert.equal(tables.filter(d=>d.name.startsWith('collab_')).length,6);
    const columns = {};
    for (const {name} of tables) {
        columns[name] = all('PRAGMA table_info("' + name.replaceAll('"','""') + '")');
    }
    for (const part of ['single','multi']) {
        const name = 'idx_qr_unique_' + part;
        const index = defs.find(d => d.name === name);
        const keys = ['collab_request_id', ...(part === 'multi' ? ['collab_sub_item_id'] : []), 'submission_seq'];
        assert.deepEqual(all('PRAGMA index_info(' + name + ')').map(c=>c.name), keys);
        assert(index && /^CREATE UNIQUE INDEX/i.test(index.sql));
        const where = index.sql.split(/\bWHERE\s+/i)[1].trim().replace(/\s+/g,' ');
        assert.equal(where,"collab_sub_item_id IS "+(part === 'single'?'':'NOT ')+"NULL AND record_kind = 'passed'");
    }
    return { defs, columns };
}

async function sample(c,kind) {
    const {all,log,request,tokens,state}=c;
    const events = [
        ['table', 'v2.0 schema 健康检查通过'],
        ['quality','取数质量 v3.0 schema 健康检查通过'],
        ['columns','取数质量双校验 schema 列巡检通过'],
        ['result',kind === 'failed' ? '抽样发现 record_kind 非法值' : kind === 'old' ? '旧索引已 DROP+重建' : '两个唯一索引已含']
    ];
    const lines = await waitFor(()=>{
        const ls=log().split('\n');
        return events.every(([,s])=>ls.some(l=>l.includes(s))) && ls;
    }, '各阶段启动日志');
    const ordered = lines.flatMap(l=>events.filter(([,s])=>l.includes(s)).map(([label])=>label));
    assert.deepEqual(ordered,events.map(e=>e[0]));
    const response = await request('POST','/api/collab/requests/99999/submit',tokens.dev);
    if(kind === 'failed'){
        assert.equal(response.status,503);
        assert.equal(response.body.code,'COLLAB_QUALITY_DUALCHECK_SCHEMA_NOT_READY');
        assert.match(response.body.detail,/record_kind/);
        assert(state.code && state.code !== 'NOT_READY');
    } else {
        assert.equal(response.status,404, '闸门成功放行至查单');
    }
    if(kind==='failed')return { state, ordered, response };
    // 等其他模块也完成迁移，避免只采到本模块就绪时的过渡结构。
    await waitFor(async()=>Object.values((await request('GET','/api/health/ready')).body.modules).every(s=>s.ready),'全库模块就绪',60000);
    return { state, ordered, response, ...objects(all) };
}
module.exports = sample;

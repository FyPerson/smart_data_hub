'use strict';
// 必须从临时快照解析各项依赖，仅做规划，不打开数据库，不起服务。
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const dir = path.resolve('wbs-server');
assert.equal(fs.readFileSync(path.join(dir,'.sdh-instance'),'utf8').trim(),'collab-extract');
const launch = require(path.join(dir,'scripts/lib/test-instance'));
const plan = launch._internals.planDefaultSource(dir);
assert.equal(plan.kind,'line');
assert.equal(plan.parent,'collab-extract');
assert.equal(path.resolve(plan.sourceDbPath),path.resolve(__dirname,'../../../task_pool.db'));
assert.equal(path.resolve(plan.resourceDirs.uploads),path.resolve(__dirname,'../../../uploads'));
require(path.join(dir,'scripts/lib/collab-extract/isolated'));
require(path.join(dir,'scripts/lib/collab-extract/flow-sample'));
require(path.join(dir,'scripts/lib/collab-extract/schema-sample'));
console.log('线库来源、附件目录、采集模块、依赖通过');

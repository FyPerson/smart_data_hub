'use strict';
// #196 独立专项，不加入 FAMILY。非零子进程如实保留，最终退出码以完整对照为准。
const assert = require('node:assert/strict');
const {preflight, fresh, inspect, samples, suite, root, git} = require('./lib/collab-extract/suite');
const assertions = require('./lib/collab-extract/assertions');
const args = process.argv.slice(2);
assert(!args.length || (args.length===2 && args[0]==='--batch'), '用法 node wbs-server/scripts/run-collab-checks.js [--batch 名称]');
preflight();
const commit = git('rev-parse','HEAD');
inspect(root);
const out = fresh(args[1] || 'collab-'+Date.now()+'-'+process.pid);
samples({out});
assert.equal(git('rev-parse','HEAD'),commit);
suite({out,commit});
assertions.main(['--compare',out]);

// IT ledger panel registration + exact label coverage. Sys-specific guards stay unchanged.
'use strict';
const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert/strict'),acorn=require('acorn');
const publicRoot=path.resolve(__dirname,'../public');
const read=p=>fs.readFileSync(path.join(publicRoot,p),'utf8');
const modules=['it-ledger-types','it-ledger','it-ledger-forms','it-ledger-records','it-ledger-racks','it-ledger-disks','it-ledger-category-views','it-ledger-aps','it-ledger-stocktakes','it-ledger-evidence','it-ledger-inspection-sheets','it-ledger-pending','it-ledger-inspections','it-ledger-export-layout','it-ledger-reconciles'];
const expected={
 categories:{server:'服务器',disk:'硬盘',laptop:'笔记本',desktop:'台式机',ap:'无线 AP',other:'其他设备',software:'软件',subscription:'订阅'},
 statuses:{in_service:'在用',in_depot:'库房',faulty:'故障',to_retire:'待报废',retired:'已报废',active:'有效',cancelled:'已停用'},
 actionNames:{register:'登记',update:'编辑资料',rack_in:'上架',rack_out:'下架',rack_move:'迁柜',rack_relocate:'柜内移位',mark_status:'调整库房状态',retire:'报废',disk_mount:'装盘',disk_unmount:'拆盘',disk_swap:'换盘',disk_move:'移盘',assign:'领用',reassign:'更换保管人',return:'归还',place:'放置',relocate:'移动位置',ap_place:'安装 AP',ap_relocate:'移动 AP',ap_unmount:'拆下 AP',renew:'续费',cancel:'停用'}
};
function walk(node,fn){if(!node||typeof node!=='object')return;fn(node);for(const value of Object.values(node)){if(Array.isArray(value))value.forEach(v=>walk(v,fn));else if(value&&typeof value==='object')walk(value,fn);}}
function literalObject(ast,name){const nodes=[];walk(ast,n=>{if(n.type==='VariableDeclarator'&&n.id.name===name)nodes.push(n.init);});assert.equal(nodes.length,1,'one '+name);assert.equal(nodes[0].type,'ObjectExpression');const out={};for(const p of nodes[0].properties){assert.equal(p.type,'Property');assert.equal(p.computed,false);assert.equal(p.value.type,'Literal');const key=p.key.name??p.key.value;assert.ok(!Object.hasOwn(out,key));out[key]=p.value.value;}return out;}
function validate(html,sources){
 assert.ok(/<body class="unified-page itl-theme">/.test(html));
 assert.ok(/it-ledger-theme\.css\?v=[^"\s]+/.test(html),'Theme B stylesheet registered after base stylesheet');
 // Copying the complete standard header also guards SVGs, dropdown children,
 // nav-item count, and userProfileArea nesting without a permissive regex parser.
 const navbar=html.match(/<nav class="navbar fixed-header">[\s\S]*?<\/nav>/);
 // 参照页 2026-12-11 由 Legacy_Archive.html（随历史台账归档页删除）改为 Quick_Log.html：两页导航只差 LOGO 渐变 id（-la / -ql），
 // 本页沿用 -la，故把参照页导航段里的 id 换成 -la 再比（只换 id，其余逐字比对不变）。
 // 先切出参照页导航段，只在段内换 id，并核对恰好换了 2 处（渐变定义 + 引用）（codex la16 L2）。
 const refNav=read('Quick_Log.html').match(/<nav class="navbar fixed-header">[\s\S]*?<\/nav>/);
 assert.ok(refNav,'reference navbar exists');
 // 定义与引用分别匹配、各恰好 1 处，且该 id 不在别处出现（codex 18R LOW）；只替换这两处
 const countOf=(s,sub)=>s.split(sub).length-1;
 const countRe=(s,re)=>(s.match(re)||[]).length;
 // 定义限定在 <linearGradient> 元素的 id 属性，引用限定在 SVG 元素（参照页挂在 <svg> 本身）的 stroke 属性（codex 18R2 L2），
 // 且都在去掉 HTML 注释之后的导航段里计数：移进注释的定义 / 引用不算（codex 19 L2）
 const refLive=refNav[0].replace(/<!--[\s\S]*?-->/g,'');
 assert.equal(countRe(refLive,/<linearGradient\b[^>]*\sid="logo-gradient-ql"/g),1,'reference navbar defines <linearGradient id="logo-gradient-ql"> exactly once outside comments');
 assert.equal(countRe(refLive,/<(?:svg|g|path|circle|rect|line|polyline|polygon|ellipse)\b[^>]*\sstroke="url\(#logo-gradient-ql\)"/g),1,'reference navbar uses stroke="url(#logo-gradient-ql)" on one SVG shape outside comments');
 assert.equal(countOf(refNav[0],'logo-gradient-ql'),2,'logo-gradient-ql appears only in its definition and its reference');
 const standard=[refNav[0].replace('id="logo-gradient-ql"','id="logo-gradient-la"').replace('url(#logo-gradient-ql)','url(#logo-gradient-la)')];
 assert.ok(navbar,'standard fixed navbar exists');
 assert.equal(navbar[0].replace(/\s+/g,' '),standard[0].replace(/\s+/g,' '),'complete standard navbar structure');
 assert.match(html,/<aside class="itl-sidebar"[^>]*>[\s\S]*?<nav id="itlTabs"/,'module navigation lives in sidebar');
 assert.match(html,/<div class="itl-workspace" id="itlWorkspace">[\s\S]*?<section id="itlContent"[\s\S]*?<aside id="itlDrawer"/,'content and detail share the workspace');
 assert.match(html,/<h1 id="itlViewTitle">/,'view-specific heading exists');
 const references=[...html.matchAll(/src="assets\/js\/(it-ledger[^"?]*)\.js\?v=([^"\s]+)"/g)];
 assert.deepEqual(references.map(x=>x[1]),modules,'complete ordered module registration');
 const asts={};for(const m of modules)asts[m]=acorn.parse(sources[m],{ecmaVersion:'latest'});
 for(const name of Object.keys(expected))assert.deepEqual(literalObject(asts['it-ledger'],name),expected[name],'exact '+name);
 const authCalls=[];
 for(const m of modules)walk(asts[m],n=>{
  if(n.type==='CallExpression'&&n.callee.type==='MemberExpression'&&['fetch','authFetch'].includes(n.callee.computed?n.callee.property.value:n.callee.property.name))throw Error('Member request bypasses authenticated entry');
  if(n.type==='CallExpression'&&n.callee.type==='Identifier'&&['fetch','authFetch'].includes(n.callee.name)){
   assert.equal(n.callee.name,'authFetch','all direct requests authenticated');authCalls.push(m);
  }
 });
 // R5 frozen implementation explicitly has authenticated binary source-file download,
 // while L.api parses JSON. Inspection evidence adds one authenticated binary entry.
 // Assert the complete three-call list exactly, never exempt arbitrary callers.
 assert.deepEqual(authCalls,['it-ledger','it-ledger-evidence','it-ledger-reconciles']);
 assert.ok(sources['it-ledger-evidence'].includes("authFetch('/api/it-assets'+url)"));
 assert.ok(sources['it-ledger-reconciles'].includes('authFetch(`/api/it-assets/reconciles/${bid}/source-file`)'));
 assert.ok(sources['it-ledger'].includes("getToken()")&&sources['it-ledger'].includes("'/api/it-assets'"));
 assert.ok(sources['it-ledger-reconciles'].includes('人工声明，待新批次验证'));
 assert.ok(/it-ledger\.css\?v=[^"\s]+/.test(html));
}
const html=read('IT_Ledger.html'),sources=Object.fromEntries(modules.map(m=>[m,read('assets/js/'+m+'.js')]));
let pass=0;function check(name,fn){fn();pass++;console.log('[OK] '+name);}
check('panel and labels exact registration',()=>validate(html,sources));
check('rack U geometry CSS and JS agree',()=>{
 const cssValues=[...read('assets/css/it-ledger.css').matchAll(/--itl-u-h:\s*(\d+)px\s*;/g)];
 assert.equal(cssValues.length,1,'one CSS U height');
 const jsValues=[];walk(acorn.parse(sources['it-ledger-racks'],{ecmaVersion:'latest'}),node=>{if(node.type==='VariableDeclarator'&&node.id.name==='U_PX')jsValues.push(node.init);});
 assert.equal(jsValues.length,1,'one JS U height');assert.equal(jsValues[0].type,'Literal');
 assert.equal(Number(cssValues[0][1]),jsValues[0].value,'rack U geometry CSS and JS agree');
});
check('missing nav-right fails closed',()=>assert.throws(()=>validate(html.replace('class="nav-right"','class="wrong"'),sources)));
check('profile outside nav-right fails closed',()=>assert.throws(()=>validate(html.replace('<div id="userProfileArea"></div>','').replace('</nav>','<div id="userProfileArea"></div></nav>'),sources)));
check('missing dropdown fails closed',()=>assert.throws(()=>validate(html.replace('class="nav-dropdown"','class="wrong"'),sources)));
check('old body class / old theme file name fail closed (#200 C1a rename)',()=>{assert.throws(()=>validate(html.replace('itl-theme','itl-plan-b'),sources));assert.throws(()=>validate(html.replace('it-ledger-theme.css','it-ledger-plan-b.css'),sources));});
check('missing workspace sidebar fails closed',()=>assert.throws(()=>validate(html.replace('class="itl-sidebar"','class="wrong"'),sources)));
check('missing detail workspace fails closed',()=>assert.throws(()=>validate(html.replace('id="itlWorkspace"','id="wrong"'),sources)));
check('missing module fails closed',()=>assert.throws(()=>validate(html.replace(/<script src="assets\/js\/it-ledger-racks[^>]+><\/script>/,''),sources)));
check('missing label fails closed',()=>assert.throws(()=>validate(html,{...sources,'it-ledger':sources['it-ledger'].replace("rack_in: '上架',",'')})));
check('wrong label fails closed',()=>assert.throws(()=>validate(html,{...sources,'it-ledger':sources['it-ledger'].replace("rack_in: '上架'","rack_in: '错误'")})));
check('unauthenticated fetch fails closed',()=>assert.throws(()=>validate(html,{...sources,'it-ledger-forms':sources['it-ledger-forms']+'\nfetch("/api/it-assets");'})));
check('window fetch fails closed',()=>assert.throws(()=>validate(html,{...sources,'it-ledger-forms':sources['it-ledger-forms']+'\nwindow.fetch("/api/it-assets");'})));
check('backend asset events have labels',()=>{
 const ast=acorn.parse(fs.readFileSync(path.join(__dirname,'../routes/it-ledger/index.js'),'utf8'),{ecmaVersion:'latest'});const found=[];
 walk(ast,n=>{if(n.type==='VariableDeclarator'&&n.id.name==='ACTIONS')found.push(n.init);});assert.equal(found.length,1);const init=found[0];assert.equal(init.type,'NewExpression');assert.equal(init.callee.name,'Set');assert.equal(init.arguments.length,1);assert.equal(init.arguments[0].type,'ArrayExpression');
 const keys=init.arguments[0].elements.map(n=>{assert.equal(n.type,'Literal');return n.value;});
 const all=['rack_in','rack_out','rack_move','rack_relocate','place','relocate','ap_place','ap_relocate','assign','reassign','return','disk_mount','disk_unmount','disk_swap','disk_move','mark_status','retire','renew','cancel','update','register','acl_grant','acl_revoke','floor_update'];
 assert.deepEqual(keys,all);const labels=literalObject(acorn.parse(sources['it-ledger'],{ecmaVersion:'latest'}),'actionNames');
 for(const key of all.slice(0,21))assert.equal(typeof labels[key],'string',key);
});
// Every attachTableSort table that falls back to the id default must order ids as numbers. Proven by running
// the real shared comparator on 2 / 10 / 9: string comparison yields 9,2,10 (the 2026-10-11 production list showed 9..4,38,37..).
// Unrecognised shapes fail closed instead of being guessed (codex 51): both call spellings are found, config objects
// must be plain literals with each key once, and an explicit defaultSort must name its field.
function isAttachTableSortCall(n){
 if(n.type!=='CallExpression'||n.callee.type!=='MemberExpression')return false;
 const p=n.callee.property;
 return n.callee.computed?p.type==='Literal'&&p.value==='attachTableSort':p.name==='attachTableSort';
}
function plainObject(node,where){
 assert.equal(node&&node.type,'ObjectExpression',where+' is a literal object');
 const props=new Map();
 for(const p of node.properties){
  assert.equal(p.type,'Property',where+' has no spread');
  assert.ok(!p.computed,where+' keys are static');
  const key=p.key.name??p.key.value;
  assert.ok(!props.has(key),where+' declares '+key+' once');
  props.set(key,p.value);
 }
 return props;
}
function literalValue(node,where){assert.equal(node.type,'Literal',where+' is a literal');return node.value;}
function defaultIdSortOrders(srcs){
 const win={escapeHtml:s=>String(s)};vm.runInNewContext(read('assets/js/unify-helpers.js'),{window:win});
 const found=[];
 for(const m of modules)walk(acorn.parse(srcs[m],{ecmaVersion:'latest'}),n=>{
  if(!isAttachTableSortCall(n))return;
  const cfg=plainObject(n.arguments[0],m+' attachTableSort config');
  const where=m+' '+(cfg.has('tableSelector')?literalValue(cfg.get('tableSelector'),m+' tableSelector'):'(no selector)');
  // Shared layer: defaultSort omitted => { field:'id', dir:'desc' }; null => no default; an object is used as written.
  let field='id',dir='desc';
  if(cfg.has('defaultSort')){
   const ds=cfg.get('defaultSort');
   if(ds.type==='Literal'&&ds.value===null)return;
   const dsProps=plainObject(ds,where+' defaultSort');
   assert.ok(dsProps.has('field'),where+' explicit defaultSort declares field');
   field=literalValue(dsProps.get('field'),where+' defaultSort.field');
   if(dsProps.has('dir'))dir=literalValue(dsProps.get('dir'),where+' defaultSort.dir');
  }
  if(field!=='id')return;
  const fieldTypes={};
  if(cfg.has('fieldTypes'))for(const [k,v] of plainObject(cfg.get('fieldTypes'),where+' fieldTypes'))fieldTypes[k]=literalValue(v,where+' fieldTypes.'+k);
  found.push({where,dir,sorted:win.UnifyHelpers.sortByField([{id:2},{id:10},{id:9}],'id',dir,{fieldTypes}).map(r=>r.id)});
 });
 return found;
}
function validateDefaultIdSort(srcs){
 const found=defaultIdSortOrders(srcs);
 assert.ok(found.some(t=>t.where==='it-ledger #itlTable'),'#itlTable defaults to id');
 for(const t of found)assert.deepEqual(t.sorted,t.dir==='asc'?[2,9,10]:[10,9,2],t.where+' default id order is numeric');
}
// Every mutation must actually change the source exactly once, so a no-op replace cannot pass as "fails closed".
function mutate(src,from,to){assert.equal(src.split(from).length-1,1,'mutation target found exactly once: '+from);const out=src.replace(from,to);assert.notEqual(out,src);return out;}
const withSource=(m,fn)=>({...sources,[m]:fn(sources[m])});
check('default id sort is numeric (real shared comparator)',()=>validateDefaultIdSort(sources));
check('id without number type fails closed',()=>assert.throws(()=>validateDefaultIdSort(withSource('it-ledger',s=>mutate(s,"fieldTypes: { id: 'number', ",'fieldTypes: { '))),/it-ledger #itlTable default id order is numeric/));
check('explicit defaultSort without field fails closed',()=>assert.throws(()=>validateDefaultIdSort(withSource('it-ledger',s=>mutate(s,"defaultSort: { field: 'id', dir: 'desc' }","defaultSort: { dir: 'desc' }"))),/#itlTable explicit defaultSort declares field/));
check('bracket-access call is checked too',()=>assert.throws(()=>validateDefaultIdSort(withSource('it-ledger-forms',s=>s+"\nUnifyHelpers['attachTableSort']({ tableSelector: '#probeTable', fieldTypes: { name: 'string' } });")),/it-ledger-forms #probeTable default id order is numeric/));
check('duplicate config key fails closed',()=>assert.throws(()=>validateDefaultIdSort(withSource('it-ledger-forms',s=>s+"\nUnifyHelpers.attachTableSort({ tableSelector: '#probeTable', fieldTypes: { id: 'number' }, fieldTypes: {} });")),/declares fieldTypes once/));
check('spread config fails closed',()=>assert.throws(()=>validateDefaultIdSort(withSource('it-ledger-forms',s=>s+"\nUnifyHelpers.attachTableSort({ ...probeConfig, tableSelector: '#probeTable' });")),/attachTableSort config has no spread/));
// #200 C1b-2 (codex 56-R H-1, §9 #8): L.mountInspectionEvidence is a dead component. Its evidence viewer (same itl-evidence-viewer class as the live
// inspection-sheet photo viewer) has no caller anywhere since the device-inspection attachment route retired with long task E / C7, so nothing in the
// browser checks ever opens it. Hard rule + hand-written inventory: across every .js / .html under wbs-server/public the name may appear exactly once,
// at its definition. Plain substring count on LF-normalised text, so it does not depend on how the call is spelled or wrapped.
// Scope of the count (prescreen C1b-2 LOW-4): comments and string literals count exactly like code, so a retirement note inside any public .js / .html
// must not spell the full function name (this very file lives outside wbs-server/public and is not scanned). Over-reporting here is intentional and safe.
// What the controls below prove (prescreen C1b-2 LOW-3): the injection / second-occurrence / drift controls are the discriminating ones (each must turn red).
// The CRLF normalisation and the two "reflowed" controls only document that the rule is independent of line endings and whitespace layout: they hold
// by construction (the name is one contiguous token, and the count is a plain substring split), so they are explanatory, not discriminating controls.
const DEAD_COMPONENT='mountInspectionEvidence';
const DEAD_COMPONENT_ALLOWED=[['assets/js/it-ledger-evidence.js',1]]; // [published path under wbs-server/public, occurrence count]
const DEAD_COMPONENT_MESSAGE='重新挂上设备巡检附件组件前，先补真实打开证据查看器的浏览器检查（#200 C1b-2，§9 #8）';
function listPublicSources(dir=publicRoot,out=[]){
 for(const ent of fs.readdirSync(dir,{withFileTypes:true})){
  const full=path.join(dir,ent.name);
  if(ent.isDirectory())listPublicSources(full,out);
  else if(ent.isFile()&&/\.(js|html)$/i.test(ent.name))out.push(path.relative(publicRoot,full).split(path.sep).join('/'));
 }
 return out;
}
function validateDeadComponent(texts){ // texts: Map<published path, raw file text>
 const found=[];
 for(const [rel,raw] of texts){const n=raw.replace(/\r\n/g,'\n').split(DEAD_COMPONENT).length-1;if(n)found.push([rel,n]);}
 found.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
 assert.deepEqual(found,DEAD_COMPONENT_ALLOWED,DEAD_COMPONENT_MESSAGE+'；'+DEAD_COMPONENT+' 出现位置应恰为 '+JSON.stringify(DEAD_COMPONENT_ALLOWED)+'，实际 '+JSON.stringify(found));
}
const publicTexts=new Map(listPublicSources().map(rel=>[rel,read(rel)]));
const withText=(rel,fn)=>{const m=new Map(publicTexts);assert.ok(m.has(rel),'control target exists: '+rel);m.set(rel,fn(m.get(rel)));return m;};
const reflow=s=>s.replace(/\r\n/g,'\n').replace(/[ \t]+/g,'\t').replace(/\n/g,'\r\n\r\n');
check('dead evidence component is not mounted anywhere (inventory: definition only)',()=>validateDeadComponent(publicTexts));
check('inventory sanity: public tree scanned includes the definition file, pages and shared scripts',()=>{assert.ok(publicTexts.has('assets/js/it-ledger-evidence.js')&&publicTexts.has('IT_Ledger.html')&&publicTexts.has('assets/js/it-ledger-inspection-sheets.js'));assert.ok(publicTexts.size>=30,'scanned '+publicTexts.size);});
check('injected call in another module fails closed with the guidance message',()=>assert.throws(()=>validateDeadComponent(withText('assets/js/it-ledger-inspection-sheets.js',s=>s+'\nL.mountInspectionEvidence(root, {});')),/重新挂上设备巡检附件组件前，先补真实打开证据查看器的浏览器检查（#200 C1b-2，§9 #8）/));
check('injected call in an html page fails closed',()=>assert.throws(()=>validateDeadComponent(withText('IT_Ledger.html',s=>s+'\n<script>L.mountInspectionEvidence();</script>')),/出现位置应恰为/)); // appended to the in-memory text, so the injection always happens whatever the closing tag looks like (codex 57 M-1)
check('injected call in a brand-new file fails closed',()=>assert.throws(()=>validateDeadComponent(new Map([...publicTexts,['assets/js/probe-new-module.js','window.L.mountInspectionEvidence();']])),/出现位置应恰为/));
check('second occurrence in the definition file fails closed',()=>assert.throws(()=>validateDeadComponent(withText('assets/js/it-ledger-evidence.js',s=>s+'\nL.mountInspectionEvidence(document.body);')),/出现位置应恰为/));
check('definition removed (inventory drift) fails closed',()=>assert.throws(()=>validateDeadComponent(withText('assets/js/it-ledger-evidence.js',s=>s.split(DEAD_COMPONENT).join('mountSomethingElse'))),/出现位置应恰为/));
check('layout independence (explanatory, not a discriminating control): reflowed whitespace / CRLF on the real tree stays green',()=>validateDeadComponent(new Map([...publicTexts].map(([rel,s])=>[rel,reflow(s)]))));
check('layout independence (explanatory, not a discriminating control): reflowed injected call (split across lines, CRLF, tabs) still fails closed',()=>assert.throws(()=>validateDeadComponent(new Map([...withText('assets/js/it-ledger-inspection-sheets.js',s=>s+'\nL\n  .mountInspectionEvidence\n  (root);')].map(([rel,s])=>[rel,reflow(s)]))),/出现位置应恰为/));
console.log(`PASS=${pass} FAIL=0`);

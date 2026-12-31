/** Fail-closed release gate. All operations use locally generated fixture data and the installed tarball. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createServer, request } from 'node:http';
import { spawn, execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
const root=process.cwd(), pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
const artifacts=path.join(root,'qa-release-artifacts'); fs.mkdirSync(artifacts,{recursive:true});
const evidence=fs.mkdtempSync(path.join(artifacts,'run-'));
const work=fs.mkdtempSync(path.join(os.tmpdir(),'ghostrun-release-'));
const consumer=path.join(work,'consumer'), project=path.join(work,'project'), home=path.join(work,'home'), gr=path.join(project,'.ghostrun');
for(const d of [consumer,project,home,gr,path.join(gr,'profiles')]) fs.mkdirSync(d,{recursive:true});
const env={ PATH:process.env.PATH, HOME:home, USERPROFILE:home, NO_COLOR:'1', CI:'true', GHOSTRUN_QUIET:'1',
  ...(process.env.PLAYWRIGHT_BROWSERS_PATH?{PLAYWRIGHT_BROWSERS_PATH:process.env.PLAYWRIGHT_BROWSERS_PATH}:{PLAYWRIGHT_BROWSERS_PATH:path.join(os.homedir(),'.cache','ms-playwright')}) };
const results=[], cleanup=[];
let cli, installed, req, origin, server, n=0;
const actual='jane.smith@example.test', wrong='jane.smyth@example.test', password='QAFixturePassword_X39ty';
const headers=['Name','Email','Company','City','Phone'];
const rows=[['Jane Smith',actual,'Alpha','Mysuru','1001'],['Bert Brown','bert@example.test','Beta','Pune','1002'],['Cora Jones','cora@example.test','Gamma','Delhi','1003'],['Dan Doe','dan@example.test','Delta','Kochi','1004'],['Eve Xu','eve@example.test','Epsilon','Goa','1005']];
const incoming=[...rows, rows[0], ['Bad Address','bad','Z','Pune','1006']];
const secrets=[...rows.map(r=>r[1]),wrong,password,'fixture-reader-only','fixture-root-only'];
function redact(s){for(const v of secrets)s=String(s).split(v).join('[REDACTED]'); return String(s).replace(/mysql:\/\/[^\s<>"']+/g,'[REDACTED]');}
function logCheck(id, title, ok, start, error){results.push({id,title,ok,ms:Date.now()-start,error: error?redact(error.message||error):''}); console.log(id,ok?'PASS':'FAIL',title,error?redact(error.message||error):'');}
async function check(id,title,fn){const start=Date.now(); try{await fn();logCheck(id,title,true,start)}catch(e){logCheck(id,title,false,start,e)}}
function cmd(bin,args,opts={}){return new Promise((resolve,reject)=>execFile(bin,args,{cwd:project,env,timeout:60_000,maxBuffer:4*1024*1024,...opts},(err,stdout,stderr)=>{if(err&&typeof err.code!=='number')reject(err);else resolve({code:err?.code??0,stdout,stderr})}));}
function ensureCode(x,expected,label='CLI'){assert.equal(x.code,expected,label+' exit code; '+redact(x.stdout+x.stderr).slice(-1500));return x}
function run(args,moreEnv={},node=process.execPath){return cmd(node,[cli,...args],{env:{...env,...moreEnv}})}
function config(allowPageScripts=false,extra={}){fs.writeFileSync(path.join(gr,'config.json'),JSON.stringify({version:'1.0',interactionMode:'auto',policies:{allowAiInCi:'off',allowAutoRepairApply:false,requireApprovalForFlowMutation:false,allowPageScripts,...extra}}))}
function profile(name,values){fs.writeFileSync(path.join(gr,'profiles',name+'.json'), JSON.stringify({name,baseUrl:origin||'http://127.0.0.1:1',auth:{strategy:'none'},...values}));}
async function flow(name,nodes,copy=false){const a=nodes.map((node,i)=>({id:String(i+1),type:'action',...node}));const file=path.join(project,'import-'+(++n)+'.json');fs.writeFileSync(file,JSON.stringify({version:'1.0.0',flow:{name,graph:{nodes:a,edges:a.slice(1).map((_,i)=>({source:String(i+1),target:String(i+2)}))}}}));ensureCode(await run(['flow:import',file,...(copy?['--as-new']:[])]),0)}
const defaultFlags=['--ci','--no-ai'];
const nav=(route='/')=>({action:'navigate',url:origin+route}), click=selector=>({action:'click',selector}), ev=(value,timeoutMs=5000)=>({action:'eval',value,timeoutMs});
function walk(d){return fs.existsSync(d)?fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(d,e.name)):[path.join(d,e.name)]):[]}
function noSecrets(text,vals=secrets){for(const v of vals)assert(!text.includes(v),'Unmasked synthetic value found in evidence')}
async function verdict(name,pass,{off=false,flags=defaultFlags,failureAction,failAt,stepCount,extra=[],moreEnv={},secretCheck=true}={}){
  const out=ensureCode(await run(['run',name,...flags,'--output','json','--reporter','junit',...(off?['--no-screenshots']:[]),...extra],moreEnv),pass?0:1);
  const json=JSON.parse(out.stdout); assert.equal(json.passed,pass);
  if(stepCount!==undefined)assert.equal(json.steps.length,stepCount);
  const failed=json.steps.filter(s=>s.status==='failed'); assert.equal(failed.length,pass?0:1);
  if(failureAction) assert((failed[0]?.action===failureAction)||(failed[0]?.name||'').includes(failureAction), 'Unexpected failure step '+redact(JSON.stringify(failed[0])));
  if(failAt!==undefined)assert.equal(json.steps.indexOf(failed[0]),failAt,'Failure occurred in wrong step');
  const dir=path.join(gr,'runs',json.runId), xml=fs.readFileSync(json.junitPath,'utf8'), html=fs.readFileSync(path.join(dir,'report.html'),'utf8');
  assert.match(xml,pass?/failures="0"/:/failures="1"/);
  assert.match(html,/<html/i);
  if(secretCheck){noSecrets(out.stdout+out.stderr+xml+html);for(const f of walk(dir).filter(f=>/\.(json|jsonl|txt|log|html|xml)$/.test(f)))noSecrets(fs.readFileSync(f,'utf8'))}
  return {json,out,xml,html,dir};
}
function listen(s){return new Promise((resolve,reject)=>{s.once('error',reject);s.listen(0,'127.0.0.1',()=>resolve(s.address().port))})}
function close(s){return new Promise(r=>s.close(()=>r()))}
const pageScript=`
const input=${JSON.stringify(incoming)};
const header=${JSON.stringify(headers)};
let cleaned=[];
document.querySelector('#run')?.addEventListener('click',()=>{
  const seen=new Set(); cleaned=input.filter(r=>r[1].includes('@')&&!seen.has(r[1])&&seen.add(r[1]));
  document.querySelector('#status').textContent=String(cleaned.length)+' contacts';
});
document.querySelector('#export')?.addEventListener('click',()=>setTimeout(()=>{
  const blob=new Blob([header.join(',')+'\\n'+cleaned.map(r=>r.join(',')).join('\\n')+'\\n'],{type:'text/csv'});
  window.csvPayloadPromise=blob.text(); window.csvPayloadPromise.then(value=>window.csvPayload=value);
  const url=URL.createObjectURL(blob); const a=document.createElement('a'); a.href=url;a.download='contacts.csv';a.click();
  setTimeout(()=>URL.revokeObjectURL(url),5000);
},300));
if(location.pathname==='/late')setTimeout(()=>document.querySelector('#late').hidden=false,4000);
document.querySelector('#field')?.addEventListener('input',e=>fetch('/received',{method:'POST',body:e.target.value}).then(()=>document.querySelector('#status').textContent='sent'));
`;
const seen=[];let flaky=0;
function fixture(){return createServer((q,s)=>{
  const route=new URL(q.url,'http://127.0.0.1').pathname;
  s.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'");
  if(route==='/fixture.css'){s.setHeader('Content-Type','text/css');return s.end('#field{position:absolute;left:20px;top:90px;width:240px;height:35px}')}
  if(route==='/fixture.js'){s.setHeader('Content-Type','text/javascript');return s.end(pageScript)}
  if(route==='/received'){let body='';q.on('data',c=>body+=c);q.on('end',()=>{seen.push(body);s.end('ok')});return}
  if(route==='/health') {s.setHeader('Content-Type','application/json');return s.end('{"ok":true}')}
  if(route==='/404'||route==='/flaky'&&++flaky%2===0){s.statusCode=404;s.setHeader('Content-Type','application/json');return s.end('{"ok":false}')}
  s.setHeader('Content-Type','text/html');
  s.end('<!doctype html><title>Contacts release fixture</title><link rel="stylesheet" href="/fixture.css"><button id="run">Run Pipeline</button><button id="export">Export CSV</button><span id="status"></span><button id="late" '+(route==='/late'?'hidden':'')+'>Late</button><input id="field" type="password"><script src="/fixture.js"></script>');
})}
function verifyOnboardingDocs(read,version){
 const docs=['README.md','MCP-SETUP.md','AGENTS.md'];
 for(const file of docs){
  const content=read(file);
  const pins=[...content.matchAll(/\bghostrun-cli@(\d+\.\d+\.\d+(?:-[\w.-]+)?)/g)].map(m=>m[1]);
  assert(pins.length>0,file+' must contain an exact GhostRun install pin');
  for(const pin of pins) assert.equal(pin,version,file+' contains a stale install pin');
  assert(content.includes('ghostrun --version'),file+' must instruct the reader to verify the installed version');
 }
 assert.equal(read('README.md').match(/Must report (\S+)/)?.[1],version,'README expected CLI version differs from package.json');
 assert.equal(read('MCP-SETUP.md').match(/should report ([\w.-]+)\./)?.[1],version,'MCP guide expected CLI version differs from package.json');
 assert.equal(read('AGENTS.md').match(/\*\*Version:\*\* (\S+)/)?.[1],version,'Agent guide version differs from package.json');
}
async function main(){
 await check('SETUP','Pack and install exact built CLI, pinned Chromium and matching onboarding docs',async()=>{
  ensureCode(await cmd('npm',['run','build'],{cwd:root,env:process.env,timeout:180_000}),0);
  ensureCode(await cmd('npm',['run','publish:check'],{cwd:root,env:process.env,timeout:120_000}),0);
  const pack=JSON.parse(ensureCode(await cmd('npm',['pack','--json','--pack-destination',evidence],{cwd:root,env:process.env,timeout:120_000}),0).stdout);
  assert.equal(pack[0].version,pkg.version);
  const tarball=path.join(evidence,pack[0].filename);
  const sha=createHash('sha256').update(fs.readFileSync(tarball)).digest('hex');
  fs.writeFileSync(tarball+'.sha256',sha+'  '+pack[0].filename+'\n');
  const sourceLock=JSON.parse(fs.readFileSync(path.join(root,'package-lock.json'),'utf8'));
  const pinned=sourceLock.packages['node_modules/playwright'].version;
  fs.writeFileSync(path.join(consumer,'package.json'),JSON.stringify({name:'qa-consumer',version:'1.0.0',private:true,dependencies:{playwright:pinned}}));
  ensureCode(await cmd('npm',['install','--engine-strict','--save-exact',path.join(evidence,pack[0].filename)],{cwd:consumer,env:{...process.env,PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD:'1'},timeout:180_000}),0);
  installed=path.join(consumer,'node_modules','ghostrun-cli');cli=path.join(installed,'ghostrun.js');req=createRequire(path.join(installed,'package.json'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(installed,'package.json'),'utf8')).version,pkg.version);
  verifyOnboardingDocs(file=>fs.readFileSync(path.join(installed,file),'utf8'),pkg.version);
  const pw=JSON.parse(fs.readFileSync(req.resolve('playwright/package.json'),'utf8')).version;
  assert.equal(pw,sourceLock.packages['node_modules/playwright'].version,'Installed Playwright differs from pinned build');
  process.env.PLAYWRIGHT_BROWSERS_PATH=env.PLAYWRIGHT_BROWSERS_PATH;
  assert(fs.existsSync(req('playwright').chromium.executablePath()),'Pinned Chromium not installed');
 });
 if(!results.at(-1).ok) return;
 server=fixture(); origin='http://127.0.0.1:'+await listen(server);cleanup.push(()=>close(server));
 config(false);
 const normal=[nav(),click('#run'),{action:'capture:download',selector:'#export',timeoutMs:5000}];
 await check('A1','Stale selector fails click, ten runs per screenshot mode',async()=>{
  await flow('stale',[nav(),{action:'click',selector:'text=Run workflow',timeoutMs:1000}]);
  for(const off of [false,true])for(let i=0;i<10;i++)await verdict('stale',false,{off,failAt:1,stepCount:2});
 });
 await check('A2','All corrected CSV fields pass, ten runs per screenshot mode',async()=>{
  await flow('correct',[...normal,{action:'assert:csv',headers,rows}]);
  for(const off of [false,true])for(let i=0;i<10;i++){const r=await verdict('correct',true,{off,stepCount:4});assert(r.json.steps.every(s=>Boolean(s.screenshotPath)===!off),'Screenshot mode not respected')}
 });
 await check('A3','Wrong email fails only CSV assertion, masked differences 10× each',async()=>{
  const expected=structuredClone(rows);expected[0][1]=wrong;
  await flow('wrong',[...normal,{action:'assert:csv',headers,rows:expected}]);
  for(const off of [false,true])for(let i=0;i<10;i++){const r=await verdict('wrong',false,{off,failAt:3,stepCount:4});for(const t of [r.json.steps[3].errorMessage,r.xml,r.html])assert.match(t,/differ.*(?:index|position)|(?:index|position).*differ/i);}
 });
 await check('A4','Legacy explicit returned Promise, correct and wrong email 10× each mode',async()=>{
  config(true);
  for(const pass of [true,false]) {
   const value=pass?actual:wrong;
   await flow('legacy-'+pass,[nav(),click('#run'),click('#export'),ev(`return new Promise((resolve,reject)=>{const interval=setInterval(()=>{if(window.csvPayload){clearInterval(interval);const result=window.csvPayload.split('\\n')[1].split(',')[1];if(result!==${JSON.stringify(value)})reject(new Error('CSV assertion: '+result+' vs '+${JSON.stringify(value)}));else resolve(true)}},25)})`)]);
   for(const off of [false,true])for(let i=0;i<10;i++){const r=await verdict('legacy-'+pass,pass,{off,stepCount:4,...(!pass?{failAt:3}:{})});if(!pass)assert.match(r.json.steps[3].errorMessage,/index|position/i)}
  }
 });
 await check('A5','CSP wait truthy; thrown evaluation reports actual cause',async()=>{
  config(true);
  await flow('wait-csp',[nav(),click('#run'),click('#export'),{action:'wait:condition',value:'Boolean(window.csvPayload)',timeoutMs:3000}]);
  await verdict('wait-csp',true,{stepCount:4});
  await flow('wait-throw',[nav(),{action:'wait:condition',value:'(()=>{throw new Error("fixture evaluation reason")})()',timeoutMs:2000}]);
  const r=await verdict('wait-throw',false,{failAt:1});assert.match(r.json.steps[1].errorMessage,/fixture evaluation reason/);

 });
 await check('B1','4-second late element passes',async()=>{await flow('late',[nav('/late'),click('#late')]);await verdict('late',true,{stepCount:2})});
 await check('B2','Missing element fails',async()=>{await flow('missing',[nav(),click('#never')]);await verdict('missing',false,{failAt:1})});
 const http=(r)=>({action:'http:request',method:'GET',url:origin+r});
 const status={action:'assert:response',assert:'status',expected:200};
 await check('B3','404 with expected 200 fails',async()=>{await flow('404',[http('/404'),status]);await verdict('404',false,{failAt:1})});
 await check('B4','Connection refusal fails',async()=>{const s=createServer(),p=await listen(s);await close(s);await flow('refused',[{action:'http:request',url:'http://127.0.0.1:'+p}]);await verdict('refused',false,{failAt:0})});
 await check('B5','Alternating fixture verdicts match 4 runs',async()=>{await flow('flaky',[http('/flaky'),status]);for(const pass of [true,false,true,false])await verdict('flaky',pass)});
 await check('B6','Stale selector cannot self-heal under any flags',async()=>{
  config(false,{allowAutoRepairApply:true});
  const db=new (req('better-sqlite3'))(path.join(gr,'data','ghostrun.db'),{readonly:true});
  try {const before=db.prepare('select graph from flows where name=?').get('stale').graph;
   for(const flags of [['--ci'],['--ci','--no-ai'],[]]){await verdict('stale',false,{flags,failAt:1});assert.equal(db.prepare('select graph from flows where name=?').get('stale').graph,before)}
   for(const f of walk(path.join(gr,'proposals','repairs')).filter(f=>f.endsWith('.json'))){const proposal=JSON.parse(fs.readFileSync(f,'utf8'));assert.notEqual(proposal.status,'applied','Repair applied without explicit approval')}
  }finally{db.close();config(false)}
 });
 await check('C1','Version equals package.json',async()=>assert.match(ensureCode(await run(['--version']),0).stdout,new RegExp(pkg.version.replaceAll('.','\\.'))));
 await check('C2','Exit codes, unknown command/flag, missing argument/profile and duplicate name',async()=>{
  await flow('exit-pass',[http('/health'),status]); await verdict('exit-pass',true); await verdict('404',false);
  for(const args of [['unknown-command'],['run'],['run','exit-pass','--profile','missing'],['run','exit-pass','--not-a-real-flag']])ensureCode(await run(args),2);
  await flow('duplicate',[http('/health'),status]);await flow('duplicate',[http('/health'),status],true);ensureCode(await run(['run','duplicate',...defaultFlags]),2);
 });
 await check('C3','Doctor missing required browser exits 1',async()=>ensureCode(await run(['doctor'],{PLAYWRIGHT_BROWSERS_PATH:path.join(work,'no-browser')}),1));
 await check('C4','Node20 rejects cleanly with exit 2',async()=>{assert(process.env.GHOSTRUN_QA_NODE20,'Missing GHOSTRUN_QA_NODE20');const node=process.env.GHOSTRUN_QA_NODE20;assert.match(ensureCode(await cmd(node,['--version']),0).stdout,/^v20\./);const r=ensureCode(await run(['doctor'],{},node),2);assert.match(r.stdout+r.stderr,/needs Node >= 22\.14\.0/i)});
 await check('C5','Pure JSON stdout',async()=>JSON.parse(ensureCode(await run(['run','exit-pass',...defaultFlags,'--output','json','--reporter','junit']),0).stdout));
 await check('C6','JUnit and HTML on passing and failing reports',async()=>{await verdict('exit-pass',true);await verdict('404',false)});
 await check('D1','Variable order from env, dotenv, profile, CLI',async()=>{
  await flow('variables',[nav(),{action:'fill',selector:'#field',value:'{{QA_VALUE}}'},{action:'wait:text',value:'sent'}]);
  const dotenv=path.join(project,'.ghostrun.env');fs.writeFileSync(dotenv,'');profile('vars',{variables:{}});
  for(const [expected,extra] of [['env',[]],['dotenv',[]],['profile',['--profile','vars']],['cli',['--profile','vars','--var','QA_VALUE=cli']]]){
   if(expected==='dotenv')fs.writeFileSync(dotenv,'QA_VALUE=dotenv');
   if(expected==='profile')profile('vars',{variables:{QA_VALUE:'profile'}});
   const before=seen.length;await verdict('variables',true,{extra,moreEnv:{QA_VALUE:'env'}});assert.deepEqual(seen.slice(before),[expected])
  }
 });
 await check('D2','Unresolved variable fails before typing',async()=>{fs.writeFileSync(path.join(project,'.ghostrun.env'),'');const before=seen.length;const r=await verdict('variables',false,{failAt:1});assert.match(r.json.steps[1].errorMessage,/Unresolved variable: QA_VALUE/);assert.equal(seen.length,before)});
 await check('D3','Secret masked in logs/report/database/screenshots',async()=>{
  await flow('password',[nav(),{action:'fill',selector:'#field',value:'{{QA_PASSWORD}}'},{action:'wait:text',value:'sent'}]);
  const before=seen.length,r=await verdict('password',true,{extra:['--var','QA_PASSWORD='+password]});assert.deepEqual(seen.slice(before),[password]);
  noSecrets(r.out.stdout+r.out.stderr,[password]);for(const f of walk(gr).filter(f=>/\.(json|jsonl|txt|log|html|xml|db|db-wal)$/.test(f))) assert(!fs.readFileSync(f).includes(Buffer.from(password)),'Secret persisted: '+path.basename(f));
  const shots=r.json.steps.map(s=>s.screenshotPath).filter(Boolean);assert(shots.length,'No screenshot captured for secret flow');
  const shot=r.json.steps[1].screenshotPath;assert(shot,'Filled password step lacks screenshot');
  const file=path.isAbsolute(shot)?shot:path.resolve(project,shot), png=req('pngjs').PNG.sync.read(fs.readFileSync(file));
  assert(png.width>260&&png.height>125,'Unexpected screenshot dimensions');
  // Password field is fixed at x=20,y=90 on fixture; sample interior pixels
  // and require a uniform opaque mask, not simply OCR missing typed text.
  for(const y of [95,100,115])for(const x of [30,60,100,200,250]){
   const i=(y*png.width+x)*4;assert.deepEqual([...png.data.subarray(i,i+4)],[31,41,55,255],'Password input was not actively masked');
  }
  for(const shot of shots){const p=path.isAbsolute(shot)?shot:path.resolve(project,shot);const o=ensureCode(await cmd('tesseract',[p,'stdout']),0);noSecrets(o.stdout,[password])}
 });
 await check('E1','Flow import update preserves identity/file/history; copy makes second',async()=>{
  await flow('identity',[http('/health'),status]);
  const db=new (req('better-sqlite3'))(path.join(gr,'data','ghostrun.db'),{readonly:true});
  const get=()=>db.prepare('select id,graph from flows where name=?').all('identity');
  try{const before=get();assert.equal(before.length,1);const files=walk(path.join(gr,'flows')).length;await flow('identity',[http('/404'),status]);assert.equal(get().length,1);assert.equal(get()[0].id,before[0].id);assert.notEqual(get()[0].graph,before[0].graph);assert.equal(walk(path.join(gr,'flows')).length,files);await flow('identity',[http('/health'),status],true);assert.equal(get().length,2);assert.equal(walk(path.join(gr,'flows')).length,files+1)}finally{db.close()}
 });
 let client;
 await check('E2','MCP server version equals package version',async()=>{
  const {Client}=await import('file://'+req.resolve('@modelcontextprotocol/sdk/client/index.js'));
  const {StdioClientTransport}=await import('file://'+req.resolve('@modelcontextprotocol/sdk/client/stdio.js'));
  client=new Client({name:'qa-release',version:'1.0.0'},{capabilities:{}});
  cleanup.push(()=>client.close());
  await client.connect(new StdioClientTransport({command:process.execPath,args:[path.join(installed,'mcp-server.js')],cwd:project,env}));
  assert.equal(client.getServerVersion().version,pkg.version)
 });
 await check('E3','MCP suites exactly match CLI and DB',async()=>{
  ensureCode(await run(['suite:create','gate-suite']),0);ensureCode(await run(['suite:add','gate-suite','exit-pass']),0);
  const r=await client.callTool({name:'list_suites'}),list=ensureCode(await run(['suite:list']),0);
  assert(!r.isError);const parsed=JSON.parse(r.content[0].text);assert.match(list.stdout,/gate-suite/);
  assert.match(JSON.stringify(parsed),/gate-suite/);
  const db=new (req('better-sqlite3'))(path.join(gr,'data','ghostrun.db'),{readonly:true});
  try {const count=db.prepare('select count(*) as n from suites').get().n;
    assert.equal(parsed.total??parsed.length??parsed.suites?.length,count,'MCP suite count mismatch')
  }finally{db.close()}
 });
 await check('E4','MCP suite alias and missing-name argument validation',async()=>{
  for(const arg of ['suite','suiteName']){const r=await client.callTool({name:'run_suite',arguments:{[arg]:'gate-suite'}});assert(!r.isError);const report=JSON.parse(r.content[0].text);assert.equal(report.success,true)}
  const missing=await client.callTool({name:'run_suite',arguments:{}});assert(missing.isError);assert.match(JSON.stringify(missing),/required|argument|suiteName/i);
 });
 if(client){await client.close();cleanup.pop()}
 await check('F1','Eval refused without explicit opt-in',async()=>{config(false);await flow('blocked-eval',[nav(),ev('return true')]);const r=await verdict('blocked-eval',false,{failAt:1});assert.match(r.json.steps[1].errorMessage,/allowPageScripts/);config(true)});
 await check('F2','Dashboard installed CLI: loopback, CSP, Host/Origin/token enforcement',async()=>{
  const s=createServer(),p=await listen(s);await close(s);const child=spawn(process.execPath,[cli,'serve','--ui','--port',String(p)],{cwd:project,env,stdio:'ignore'}); 
  const call=(method,route,headers={},body)=>new Promise((resolve,reject)=>{const q=request({hostname:'127.0.0.1',port:p,method,path:route,headers:{...headers,...(body?{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}:{})}},r=>{let body='';r.on('data',c=>body+=c);r.on('end',()=>resolve({status:r.statusCode,headers:r.headers,body}))});q.on('error',reject);q.setTimeout(5000,()=>q.destroy());q.end(body)});
  try {let reply;for(let i=0;i<100;i++){try{reply=await call('GET','/');break}catch{await new Promise(r=>setTimeout(r,100))}} assert.equal(reply?.status,200);
   const portHex=p.toString(16).toUpperCase().padStart(4,'0');
   const listeners=['/proc/net/tcp','/proc/net/tcp6'].flatMap(file=>fs.readFileSync(file,'utf8').split('\n').map(line=>line.trim().split(/\s+/)).filter(cols=>cols[3]==='0A'&&cols[1]?.endsWith(':'+portHex)).map(cols=>cols[1]));
   assert.deepEqual(listeners,['0100007F:'+portHex],'Dashboard listener must be exactly IPv4 loopback');
   const csp=reply.headers['content-security-policy'];assert.match(csp,/script-src 'nonce-/);assert(!csp.includes("'unsafe-eval'"));
   assert.equal((await call('GET','/api/flows',{Host:'bad.example'})).status,403);assert.equal((await call('GET','/api/flows',{Origin:'https://bad.example'})).status,403);
   const body=JSON.stringify({command:'status',args:[]});assert.equal((await call('POST','/api/commands/run',{},body)).status,403);const token=reply.body.match(/const DASHBOARD_TOKEN = '([a-f0-9]{64})'/)?.[1];assert(token);
   assert.equal((await call('POST','/api/commands/run',{'x-ghostrun-dashboard':token,Origin:'http://127.0.0.1:'+p},body)).status,200)
  }finally{child.kill('SIGINT')}
 });
 await check('F3','Installed consumer npm audit zero',async()=>{const r=ensureCode(await cmd('npm',['audit','--omit=dev','--json'],{cwd:consumer,env:process.env}),0);assert.equal(JSON.parse(r.stdout).metadata.vulnerabilities.total,0)});
 await check('F4','Actual browser + API fixture: no non-target network connect',async()=>{
  // Per-thread traces avoid interleaved unfinished/resumed calls. If a trace
  // nevertheless contains a split call, reassemble it before testing the result.
  const complete=(trace)=>{
   const lines=[]; let pending;
   for(const line of trace.split('\n')){
    if(line.includes('<unfinished ...>')){
     assert(!pending,'Overlapping incomplete syscalls in per-thread trace');
     pending=line.replace(/\s*<unfinished \.\.\.>$/, ''); continue;
    }
    if(/^<\.\.\. \w+ resumed>/.test(line)){
     assert(pending,'Incomplete network trace: missing syscall entry');
     lines.push(pending+line.replace(/^<\.\.\. \w+ resumed>/,'')); pending=undefined; continue;
    }
    lines.push(line);
   }
   if(pending) lines.push(pending); // fail closed if the destination lacks a return value
   return lines.filter(l=>/sa_family=AF_INET6?[,}]/.test(l));
  };
  const failedRouteProbe=l=>/connect\(\d+<UDPv6:[^>]*>.*,.*sa_family=AF_INET6/.test(l)&&l.includes('htons(443)')&&l.includes('"2001:4860:4860::8888"')&&l.includes('= -1 ENETUNREACH');
  const probe='connect(18<UDPv6:[65269]>, {sa_family=AF_INET6, sin6_port=htons(443), inet_pton(AF_INET6, "2001:4860:4860::8888", &sin6_addr)}, 28';
  assert(failedRouteProbe(complete(probe+' <unfinished ...>\n<... connect resumed>) = -1 ENETUNREACH')[0]));
  assert(!failedRouteProbe(complete(probe+' <unfinished ...>\n<... connect resumed>) = 0')[0]));
  assert(!failedRouteProbe(complete(probe+' <unfinished ...>')[0]));
  for(const name of ['correct','exit-pass','stale']){
   const trace=path.join(work,'trace-'+name+'.log');
   const r=await cmd('strace',['-ff','-qq','-yy','-e','trace=connect,sendto,sendmsg,sendmmsg','-o',trace,process.execPath,cli,'run',name,...(name==='stale'?[]:defaultFlags),'--output','json'],{timeout:90_000});ensureCode(r,name==='stale'?1:0);
   const traceFiles=fs.readdirSync(work).filter(f=>f.startsWith(path.basename(trace)+'.')&&/\.\d+$/.test(f));
   assert(traceFiles.length>0,'No per-thread network traces found');
   const lines=traceFiles.flatMap(f=>complete(fs.readFileSync(path.join(work,f),'utf8')));
   assert(lines.some(l=>l.includes('127.0.0.1')),'No fixture network activity captured');
   for(const l of lines){
    // Chromium's IPv6 reachability heuristic uses a UDP connect to ask whether
    // a route exists. ENETUNREACH proves this specific probe transmitted nothing.
    // Never exempt successful external connects or sends.
    // https://chromium.googlesource.com/chromium/src/+/main/net/dns/
    if(failedRouteProbe(l))continue;
    assert((l.includes('sin_addr=inet_addr("127.0.0.1")')||l.includes('inet_pton(AF_INET6, "::1"'))&&l.includes('htons('+new URL(origin).port+')'),'Non-target network connection attempted: '+l)
   }
  }
 });
 await mysqlGate();
 // Preserve the old gate in full, including its real TLS fixture.
 const context={check,assert,config,profile,flow,run,verdict,listen,close,ensureCode,secrets,noSecrets,project,gr,req,work,defaultFlags,walk,env,cli,cmd};
 for(const [module,entry] of [
  ['./qa23-auth.mjs','qa23Auth'], ['./qa23-api.mjs','qa23Api'],
  ['./qa23-suites.mjs','qa23Suites'], ['./qa23-ui.mjs','qa23Ui'],
  ['./qa23-mailbox.mjs','qa23Mailbox'],
 ]){
  config(false);
  // Load within the reporting guard so an incomplete fixture module cannot
  // prevent the Markdown/JUnit artifacts from documenting a blocked release.
  try{
   const gate=(await import(module))[entry];
   assert.equal(typeof gate,'function','Missing gate export: '+entry);
   await gate(context);
  }catch(e){logCheck('G23-HARNESS','Alpha.23 fixture '+entry+' completed',false,Date.now(),e)}
 }
 await check('G23-21','Every original alpha.22 release gate check passed exactly once',async()=>{
  for(const id of baseExpected){
   const matches=results.filter(r=>r.id===id);
   assert.equal(matches.length,1,'Missing or duplicate alpha.22 check: '+id);
   assert(matches[0].ok,'Alpha.22 regression: '+id);
  }
 });
}
async function mysqlGate(){
 await check('G1','Loopback fixture read-only query passes',async()=>{
  const key='GHOSTRUN_MYSQL_TEST_URL', raw=process.env[key];assert(raw,'Missing dedicated loopback MySQL fixture');const u=new URL(raw);
  assert(['127.0.0.1','localhost','[::1]'].includes(u.hostname)&&u.pathname==='/ghostrun_fixture'&&u.username==='ghostrun_reader'&&u.password==='fixture-reader-only','Refusing non-fixture DB');
  profile('mysql-loop',{services:{mysql:{connectionSecret:key}}});
  await flow('mysql-good',[{action:'db:assert',databaseEngine:'mysql',sql:'SELECT id FROM contacts WHERE tenant_id=?',params:['alpha'],expected:'mine',assertType:'scalar'}]);
  const e={[key]:raw,GHOSTRUN_MYSQL_TEST_URL_SERVER_PUBLIC_KEY:process.env.GHOSTRUN_MYSQL_TEST_URL_SERVER_PUBLIC_KEY};
  await verdict('mysql-good',true,{extra:['--profile','mysql-loop'],moreEnv:e});
 });
 const tls='GHOSTRUN_TLS_MYSQL_URL',badHost='GHOSTRUN_TLS_WRONG_HOST_URL',plain='GHOSTRUN_TLS_PLAINTEXT_URL';
 const names=[tls,badHost,plain],hosts=['mysql-staging.fixture.test','wrong-staging.fixture.test','mysql-plaintext.fixture.test'];
 const vars={};
 for(let i=0;i<names.length;i++){
  const raw=process.env[names[i]];if(!raw){await check('G-SETUP','Required real TLS fixture env',()=>{throw Error('Missing '+names[i])});return}
  const u=new URL(raw);assert.equal(u.hostname,hosts[i]);assert.equal(u.pathname,'/ghostrun_fixture');assert.equal(u.username,'ghostrun_reader');assert.equal(u.password,'fixture-reader-only');
  assert((await lookup(u.hostname,{all:true})).every(a=>a.address==='127.0.0.1'),'Refusing non-loopback fixture DNS');
  vars[names[i]]=raw;
 }
 const ca=process.env.GHOSTRUN_TLS_MYSQL_CA_PATH,wrongCA=process.env.GHOSTRUN_TLS_WRONG_CA_PATH;
 assert(ca&&wrongCA,'Missing TLS fixture CAs');
 const writer=new URL(vars[tls]);writer.username='ghostrun_writer';vars.QA_MYSQL_WRITER=writer.toString();
 const updater=new URL(vars[tls]);updater.username='ghostrun_updater';vars.QA_MYSQL_UPDATER=updater.toString();
 const ip=new URL(vars[tls]);ip.hostname='192.0.2.1';vars.QA_MYSQL_IP=ip.toString();
 const profileTls=(label,key=tls,tlsCa=ca,allowedHosts=hosts)=>profile(label,{services:{mysql:{connectionSecret:key,tlsCa,allowedHosts}}});
 profileTls('tls');profileTls('not-listed',tls,ca,[hosts[1]]);profileTls('ip','QA_MYSQL_IP',ca,['192.0.2.1']);
 profileTls('no-tls',plain);profileTls('bad-ca',tls,wrongCA);profileTls('wrong-host',badHost);profileTls('writer','QA_MYSQL_WRITER');profileTls('updater','QA_MYSQL_UPDATER');
 const secretValues=['fixture-reader-only',...Object.values(vars),'-----BEGIN CERTIFICATE-----','GRANT INSERT','GRANT SELECT','GRANT UPDATE'];
 async function fail(profileName,expected,reason,extra={}){
  const o=ensureCode(await run(['run','mysql-good',...defaultFlags,'--output','json','--reporter','junit','--profile',profileName],{...vars,...extra}),expected);
  assert.match(o.stdout+o.stderr,reason);noSecrets(o.stdout+o.stderr,secretValues);
  const j=JSON.parse(o.stdout);if(j.junitPath){const x=fs.readFileSync(j.junitPath,'utf8');assert.match(x,/failures="1"/);noSecrets(x,secretValues)}
 }
 await check('G2','Remote without policy rejected exit 2',async()=>{config(false);await fail('tls',2,/allowRemoteMysql=true/);config(false,{allowRemoteMysql:true})});
 config(false,{allowRemoteMysql:true});
 for(const [id,prof,code,reason] of [
  ['G3','not-listed',2,/not allowlisted/],['G4','ip',2,/IP certificate identity|literal IP/],
  ['G5','no-tls',1,/HANDSHAKE_NO_SSL_SUPPORT/],['G6','bad-ca',1,/HANDSHAKE_SSL_ERROR/],
  ['G7','wrong-host',1,/HANDSHAKE_SSL_ERROR/],['G8','writer',1,/MYSQL_NOT_READ_ONLY/],['G9','updater',1,/MYSQL_NOT_READ_ONLY/]
 ]) await check(id,prof+' fixture refused',()=>fail(prof,code,reason));
 await check('G10','SELECT-only verified TLS reader succeeds',async()=>{const r=await verdict('mysql-good',true,{extra:['--profile','tls'],moreEnv:vars});noSecrets(r.out.stdout+r.out.stderr+r.xml+r.html,secretValues)});
 await check('G11','Mutation denied by validator and read-only session',async()=>{
  await flow('mysql-write',[{action:'db:assert',databaseEngine:'mysql',sql:'INSERT INTO contacts VALUES (?,?)',params:['qa-must-not-insert','alpha'],expected:'',assertType:'empty'}]);
  const r=await verdict('mysql-write',false,{extra:['--profile','tls'],moreEnv:vars,failAt:0});assert.match(r.json.steps[0].errorMessage,/read-only SELECT/i);
  // Direct probe is restricted to the same verified fixture, and only attempts
  // a write inside a transaction whose READ ONLY setting forbids any write.
  const mysql=req('mysql2/promise');const c=await mysql.createConnection({host:writer.hostname,port:Number(writer.port),user:writer.username,password:writer.password,database:writer.pathname.slice(1),ssl:{ca:fs.readFileSync(ca),rejectUnauthorized:true,minVersion:'TLSv1.2'}});
  try{await c.query('SET SESSION TRANSACTION READ ONLY');await c.query('START TRANSACTION READ ONLY');await assert.rejects(c.execute('INSERT INTO contacts VALUES (?,?)',['qa-must-not-insert','alpha']),{code:'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION'});await c.rollback()}finally{await c.end()}
 });
 await check('G12','Actual remote session read-only, limits set',async()=>{
  const container=process.env.GHOSTRUN_TLS_CONTAINER;
  assert.equal(container,'ghostrun-mysql-verified-tls','Expected dedicated TLS fixture log container');
  const query="SELECT argument FROM mysql.general_log WHERE command_type IN ('Query','Execute') AND user_host LIKE 'ghostrun_reader%' AND (argument LIKE 'SET SESSION%' OR argument LIKE 'START TRANSACTION%') ORDER BY event_time";
  const out=ensureCode(await cmd('docker',['exec',container,'mysql','-uroot','-pfixture-root-only','-Nse',query],{env:process.env}),0);
  for(const statement of [/SET SESSION TRANSACTION READ ONLY/i,/SET SESSION max_execution_time = 5000/i,/SET SESSION sql_select_limit = 1000/i,/START TRANSACTION READ ONLY/i])assert.match(out.stdout,statement);
 });
 await check('G13','Globally disabled TLS verification refused',()=>fail('tls',2,/disabled TLS verification/,{NODE_TLS_REJECT_UNAUTHORIZED:'0'}));
 await check('G14','Doctor TLS and grants accurate, no credentials',async()=>{
  for(const [prof,code,markers] of [['tls',0,['Remote MySQL TLS — on','SELECT/USAGE only']],['writer',1,['MYSQL_NOT_READ_ONLY']],['wrong-host',1,['off or not verified']]]){
   const r=ensureCode(await run(['services','doctor','--profile',prof],vars),code);for(const marker of markers)assert((r.stdout+r.stderr).includes(marker));noSecrets(r.stdout+r.stderr,secretValues)
  }
 });
}
function escapeXml(s){return String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&apos;")}
const baseExpected=['SETUP',...Array.from({length:5},(_,i)=>'A'+(i+1)),...Array.from({length:6},(_,i)=>'B'+(i+1)),...Array.from({length:6},(_,i)=>'C'+(i+1)),...Array.from({length:3},(_,i)=>'D'+(i+1)),...Array.from({length:4},(_,i)=>'E'+(i+1)),...Array.from({length:4},(_,i)=>'F'+(i+1)),...Array.from({length:14},(_,i)=>'G'+(i+1))];
function writeReports(){
 const expected=[...baseExpected,...Array.from({length:21},(_,i)=>'G23-'+String(i+1).padStart(2,'0'))];
 for(const id of expected)if(results.filter(r=>r.id===id).length!==1)results.push({id,title:'Required check missing or duplicated',ok:false,ms:0,error:'Release gate incomplete'});
 const total=results.length,fail=results.filter(r=>!r.ok).length;
 const report=['# GhostRun release gate', '', 'Version: '+pkg.version+' | Node '+process.version,'', 'Passed: '+(total-fail)+' / '+total, '', '| ID | Result | Check | Duration |', '|---|---|---|---|',...results.map(r=>'| '+r.id+' | '+(r.ok?'PASS':'FAIL')+' | '+r.title.replaceAll('|','\\|')+' | '+r.ms+' ms |'),'',...results.filter(r=>!r.ok).flatMap(r=>['## '+r.id+' failure','',r.error,''])].join('\n');
 const xml='<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="qa-release" tests="'+total+'" failures="'+fail+'" errors="0">'+results.map(r=>'<testcase classname="qa-release" name="'+escapeXml(r.id+' '+r.title)+'" time="'+r.ms/1000+'">'+(!r.ok?'<failure message="'+escapeXml(r.error.slice(0,500))+'">'+escapeXml(r.error)+'</failure>':'')+'</testcase>').join('\n')+'</testsuite>\n';
 fs.writeFileSync(path.join(evidence,'qa-release-report.md'),report);fs.writeFileSync(path.join(evidence,'qa-release.xml'),xml);return fail;
}
try{await main()}catch(e){logCheck('HARNESS','Gate completed all required checks',false,Date.now(),e)}
finally{for(const end of cleanup.reverse()){try{await end()}catch(e){logCheck('CLEANUP','Fixture close',false,Date.now(),e)}} const failed=writeReports();if(failed)process.exitCode=1;console.log('Release artifacts:',evidence)}

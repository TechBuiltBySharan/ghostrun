// Disposable browser-driver-only benchmark: trusted synthetic loopback, no GhostRun CLI.
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { availableParallelism, platform, arch, release, loadavg } from 'node:os';

const args=Object.fromEntries(process.argv.slice(2).reduce((pairs,v,i,all)=>{if(i%2===0){if(!v.startsWith('--')||!all[i+1])throw Error('Expected key/value flags');pairs.push([v.slice(2),all[i+1]]);}return pairs},[]));
const output=resolve(args.output||'');
const chrome=resolve(args.chrome||'');
const packageRoot=resolve(args.playwright||'');
const mode=args.mode||'proof';
const count=Number(args.count||25);
const order=Number(args.order||0);
const assert=(x,msg)=>{if(!x)throw Error(msg)};
assert(['proof','fresh','reuse'].includes(mode)&&Number.isInteger(count)&&count>=1&&count<=100,'Invalid mode/count');
assert((await stat(chrome)).isFile(),'Expected explicit trusted Chrome file');
assert(JSON.parse(await readFile(join(packageRoot,'package.json'),'utf8')).version==='1.61.1','Expected pinned Playwright');
const chromeVersion=execFileSync(chrome,['--version'],{encoding:'utf8',timeout:5000}).trim();
assert(chromeVersion==='Google Chrome for Testing 159.0.8154.112','Expected pinned Chrome version');
const {chromium}=createRequire(import.meta.url)(packageRoot);
await mkdir(output,{mode:0o700});
const HTML='<!doctype html><title>QA fixture</title><label>Name <input id="name"></label><button id="submit" onclick="document.getElementById(\'result\').textContent=\'Welcome \'+document.getElementById(\'name\').value">Submit</button><p id="result"></p>';
const sha=createHash('sha256').update(HTML).digest('hex');
assert(sha==='66d33dfb4602cb0810bca80a0a23bf460e90fa88071e40f889f926b5309a6dfb','Fixture differs from previous 100-case suite');
const hits=[];
const server=createServer((req,res)=>{
  hits.push(req.url);
  if(req.method==='GET'&&req.url==='/index'){
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Content-Length':Buffer.byteLength(HTML),'Cache-Control':'no-store'});res.end(HTML);
  }else{res.writeHead(404);res.end();}
});
await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
const origin='http://127.0.0.1:'+server.address().port;
const names=['navigate','fill','click','assert:text','assert:title','assert:url','assert:element'];
const counters={launches:0,closedBrowsers:0,contexts:0,closedContexts:0};
const cleanEnv={};for(const k of ['PATH','HOME','XDG_CACHE_HOME','TMPDIR','TMP','TEMP','LANG','LC_ALL'])if(process.env[k])cleanEnv[k]=process.env[k];
async function launch(){const b=await chromium.launch({executablePath:chrome,headless:true,chromiumSandbox:true,timeout:15000,env:cleanEnv});counters.launches++;assert(b.version()==='159.0.8154.112','Runtime browser mismatch');return b}
async function closeBrowser(b){await b.close();assert(!b.isConnected(),'Browser did not disconnect');counters.closedBrowsers++}
function requestCount(start,n){const got=hits.slice(start);assert(got.filter(x=>x==='/index').length===n&&!got.some(x=>!['/index','/favicon.ico'].includes(x)),'Unexpected fixture requests');return {index:n,favicon:got.filter(x=>x==='/favicon.ico').length}}
async function one(b,i,{wrong=false,isolate=false,poison=false,screenshot=false}={}){
  const identity='QA Person '+String(i).padStart(3,'0');
  assert(b.isConnected()&&b.contexts().length===0,'Browser unavailable or prior context not closed');
  const before=hits.length,steps=[];let ctx,page,failed=false,blocked=false,isolated=false,poisoned=false,shot=null;
  try{
    ctx=await b.newContext({viewport:{width:800,height:600},deviceScaleFactor:1,serviceWorkers:'block',acceptDownloads:false});counters.contexts++;
    await ctx.route('**/*',async route=>{
      let ok=false;try{ok=new URL(route.request().url()).origin===origin}catch{}
      if(!ok){blocked=true;await route.abort();return}
      try{const response=await route.fetch({maxRedirects:0,timeout:5000});if(response.status()>=300&&response.status()<400){blocked=true;await route.abort();return}await route.fulfill({response})}catch{blocked=true;await route.abort().catch(()=>{})}
    });
    await ctx.routeWebSocket('**/*',async ws=>{blocked=true;await ws.close()});
    if(isolate)assert((await ctx.cookies(origin)).length===0,'Cookie leak before navigation');
    page=await ctx.newPage();page.setDefaultTimeout(3000);page.on('popup',async p=>{blocked=true;await p.close().catch(()=>{})});
    assert(ctx.pages().length===1,'Prior tab leaked');
    for(let j=0;j<names.length;j++){
      const action=names[j];if(failed){steps.push({index:j+1,action,status:'skipped'});continue}
      const t=performance.now();
      try{
        assert(!blocked,'Blocked request');
        switch(action){
          case 'navigate':{
            const response=await page.goto(origin+'/index',{waitUntil:'domcontentloaded',timeout:5000});assert(response?.ok(),'Navigation failed');
            if(isolate){const state=await page.evaluate(()=>[localStorage.getItem('qa-marker'),sessionStorage.getItem('qa-marker'),document.cookie]);assert(state[0]===null&&state[1]===null&&state[2]==='','Prior state leaked');isolated=true}
            break;
          }
          case 'fill':await page.locator('#name').fill(identity,{timeout:3000});break;
          case 'click':await page.locator('#submit').click({timeout:3000});break;
          case 'assert:text':await page.getByText(wrong?'Impossible':'Welcome '+identity,{exact:false}).first().waitFor({state:'visible',timeout:3000});break;
          case 'assert:title':assert((await page.title()).toLowerCase().includes('qa fixture'),'Wrong title');break;
          case 'assert:url':assert(page.url().includes('/index'),'Wrong URL');break;
          case 'assert:element':await page.locator('#result').waitFor({state:'visible',timeout:3000});break;
        }
        assert(!blocked&&new URL(page.url()).origin===origin&&ctx.pages().length===1,'Unexpected origin/page');
        steps.push({index:j+1,action,status:'passed',durationMs:Math.floor(performance.now()-t)});
      }catch{failed=true;steps.push({index:j+1,action,status:'failed',durationMs:Math.floor(performance.now()-t)})}
    }
    if(poison){
      assert(isolate&&!failed,'Poison only passing isolation case');
      await ctx.addCookies([{name:'qa-marker',value:'first-context',url:origin}]);
      const state=await page.evaluate(()=>{localStorage.setItem('qa-marker','first-local');sessionStorage.setItem('qa-marker','first-session');return[localStorage.getItem('qa-marker'),sessionStorage.getItem('qa-marker'),document.cookie]});
      assert(state[0]==='first-local'&&state[1]==='first-session'&&state[2].includes('first-context'),'Contamination did not take effect');
      const tab=await ctx.newPage();assert(tab.url()==='about:blank'&&ctx.pages().length===2,'Extra tab not created');poisoned=true;
    }
    if(failed&&screenshot){
      assert(!blocked&&page.url()===origin+'/index','Refuse unexpected screenshot origin');
      const png=await page.screenshot({timeout:3000});assert(png.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&png.readUInt32BE(16)===800&&png.readUInt32BE(20)===600,'Invalid PNG');
      shot='failure-'+i+'.png';await writeFile(join(output,shot),png,{flag:'wx',mode:0o600});
    }
    const expected=wrong?['passed','passed','passed','failed','skipped','skipped','skipped']:Array(7).fill('passed');
    assert(!blocked&&JSON.stringify(steps.map(x=>x.status))===JSON.stringify(expected),'Wrong verdict '+JSON.stringify(steps));
    return {name:identity,passed:!failed,expectedFailure:wrong,steps,isolated,poisoned,screenshot:shot,requests:requestCount(before,1)};
  }finally{
    if(ctx){await ctx.close();counters.closedContexts++;assert(b.contexts().length===0&&(!page||page.isClosed()),'Context/page remained open')}
  }
}
const result={scope:'standalone Playwright driver, not GhostRun CLI',mode,count,order,platform:platform(),architecture:arch(),kernel:release(),cpu:availableParallelism(),node:process.version,chrome:chromeVersion,playwright:'1.61.1',fixtureSha256:sha,viewport:[800,600],deviceScaleFactor:1,sandbox:true};
try{
  if(mode==='proof'){
    const b=await launch();const before=hits.length;
    try{
      const oneResult=await one(b,1,{isolate:true,poison:true});
      const twoResult=await one(b,2,{isolate:true,wrong:true,screenshot:true});
      const threeResult=await one(b,3,{isolate:true});
      assert(oneResult.poisoned&&twoResult.isolated&&threeResult.isolated&&!twoResult.passed&&threeResult.passed&&b.isConnected(),'Isolation/failure recovery failed');
      result.cases=[oneResult,twoResult,threeResult];result.requests=requestCount(before,3);result.browserSurvivedAssertionFailure=true;
    }finally{await closeBrowser(b)}
    const beforeClosed=hits.length;let refused=false;
    try{await one(b,4)}catch{refused=true}
    assert(refused&&hits.length===beforeClosed,'Closed browser did not fail closed');
    result.closedBrowserRefusedWithoutRequest=refused;
    assert(counters.launches===1&&counters.closedBrowsers===1&&counters.contexts===3&&counters.closedContexts===3,'Incorrect lifecycle');
  }else{
    const cases=[];const before=hits.length;const hostLoadStart=loadavg();let b;
    const start=performance.now();
    try{
      if(mode==='reuse')b=await launch();
      for(let i=1;i<=count;i++){
        if(mode==='fresh')b=await launch();
        try{cases.push(await one(b,i))}finally{if(mode==='fresh'){await closeBrowser(b);b=null}}
      }
    }finally{if(b)await closeBrowser(b)}
    result.wallSeconds=(performance.now()-start)/1000;result.hostLoadStart=hostLoadStart;result.hostLoadEnd=loadavg();
    result.cases=cases;result.requests=requestCount(before,count);assert(cases.every(c=>c.passed&&c.steps.length===7&&c.steps.every(s=>s.status==='passed')),'Case failed');
    result.passed=count;result.failed=0;result.steps=count*7;result.casesPerSecond=count/result.wallSeconds;
    assert(counters.launches===(mode==='fresh'?count:1)&&counters.closedBrowsers===counters.launches&&counters.contexts===count&&counters.closedContexts===count,'Incorrect lifecycle');
  }
  result.counters={...counters};await writeFile(join(output,'results.json'),JSON.stringify(result),{flag:'wx',mode:0o600});
  console.log(JSON.stringify({...result,cases:undefined}));
}finally{await new Promise(ok=>server.close(ok))}

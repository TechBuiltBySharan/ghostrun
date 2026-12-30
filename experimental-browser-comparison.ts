// Experimental local-only CLI comparison; no default behavior change,
// credential access, real-site navigation, arbitrary scripts or launch flags.
import { chromium, type Page, type Browser, type BrowserContext } from 'playwright';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

export const comparisonChromeVersion = '159.0.8154.112';
const pngLimit = 5 * 1024 * 1024;
const magic = Buffer.from([137,80,78,71,13,10,26,10]);
const browserActions = new Set(['navigate','click','fill','assert:text','assert:title','assert:url','assert:element']);
export type ComparisonOptions = {driver:'playwright-pinned';chrome:string}|{driver:'wisphelm-v0.0.3'|'wisphelm-v0.0.4';wisphelm:string;chrome:string};
export interface ComparisonStep {id:string;kind:string;url:string;selector:string;value:string}
export interface ComparisonPlan {name:string;origin:string;steps:ComparisonStep[]}
export interface ComparisonStepResult {index:number;id:string;action:string;status:'passed'|'failed'|'skipped';durationMs:number;httpStatus:0;error:string}
export interface ComparisonResult {name:string;passed:boolean;error:string;durationMs:number;steps:ComparisonStepResult[];screenshot?:Buffer}
const fail=(message:string):never=>{throw new Error(message);};
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
function keys(v:Record<string,unknown>,allowed:readonly string[]){if(Object.keys(v).some(k=>!allowed.includes(k)))fail('Comparison refuses unsupported fields');}
function literal(v:unknown,max=256):v is string{return typeof v==='string'&&Buffer.byteLength(v)<=max&&!/[\x00-\x1f\x7f]/.test(v)&&!v.includes('{{');}
function id(v:unknown):v is string{return typeof v==='string'&&/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(v);}
function fixtureUrl(v:unknown,leaves:readonly string[]):string{
  if(typeof v!=='string')return fail('Comparison requires literal loopback fixture');
  const m=/^(http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4}))(\/[A-Za-z0-9-]+)$/.exec(v);
  if(!m||Number(m[2])>65535||!leaves.includes(m[3]))return fail('Comparison requires literal loopback fixture');
  return m[1];
}
function trusted(file:string,base?:string):string{
  if(!path.isAbsolute(file)||/[\x00-\x1f\x7f]/.test(file)||(base&&path.basename(file)!==base))fail('Explicit trusted binary required');
  const s=fs.lstatSync(file);
  if(!s.isFile()||fs.realpathSync(file)!==file||!(s.mode&0o111))fail('Trusted binary must be a canonical executable');
  return file;
}
export function parseComparisonOptions(argv:string[]):ComparisonOptions|null{
  if(!argv.some(a=>a.startsWith('--comparison-')))return null;
  if(process.platform!=='linux'||!['run','suite:run'].includes(argv[0])||!argv[1]||argv[1].startsWith('--'))return fail('Comparison supports only Linux run or suite:run');
  let chosen:ComparisonOptions|undefined;const seen=new Set<string>();
  for(let i=2;i<argv.length;i++){
    const f=argv[i];if(seen.has(f))return fail('Duplicate comparison option');seen.add(f);
    if(f==='--ci'||f==='--no-ai')continue;
    if(f==='--output'&&argv[i+1]==='json'){i++;continue;}
    if(f==='--reporter'&&argv[i+1]==='junit'){i++;continue;}
    if(f==='--comparison-playwright'&&!chosen&&argv[i+1]){chosen={driver:'playwright-pinned',chrome:trusted(argv[++i],'chrome-headless-shell')};continue;}
    if((f==='--comparison-wisphelm'||f==='--comparison-wisphelm-v0.0.4')&&!chosen&&argv[i+1]&&argv[i+2]){chosen={driver:f==='--comparison-wisphelm'?'wisphelm-v0.0.3':'wisphelm-v0.0.4',wisphelm:trusted(argv[++i]),chrome:trusted(argv[++i],'chrome-headless-shell')};continue;}
    return fail('Comparison refuses unsupported or ambiguous options');
  }
  if(!chosen||!['--ci','--no-ai','--output','--reporter'].every(x=>seen.has(x)))return fail('Comparison requires --ci --no-ai --output json --reporter junit and one explicit driver');
  return chosen;
}
export function assertComparisonProject():void{
  const cwd=process.cwd();
  if(!cwd.startsWith('/tmp/')||fs.realpathSync(cwd)!==cwd||!fs.lstatSync(cwd).isDirectory()||(fs.statSync(cwd).mode&0o077)!==0)fail('Comparison requires private disposable /tmp project');
  const dot=path.join(cwd,'.ghostrun'),cfg=path.join(dot,'config.json');
  if(!fs.lstatSync(dot).isDirectory()||fs.realpathSync(dot)!==dot||!fs.lstatSync(cfg).isFile()||fs.realpathSync(cfg)!==cfg)fail('Comparison requires real project-local config');
  const v=JSON.parse(fs.readFileSync(cfg,'utf8')) as unknown;
  if(!object(v)||v.activeProfile||!object(v.policies)||v.policies.allowAiInCi!=='off')fail('Comparison requires no active profile and AI off');
}
export type ValidComparisonFlow={kind:'browser';plan:ComparisonPlan;nodes:Record<string,unknown>[]}|{kind:'api';nodes:Record<string,unknown>[]};
export function normalizeComparisonFlow(name:string,graph:unknown,appUrl?:string|null):ValidComparisonFlow{
  if(!literal(name,128)||!name||appUrl||!object(graph)||graph.appUrl||!Array.isArray(graph.nodes)||!Array.isArray(graph.edges))return fail('Invalid comparison graph');
  keys(graph,['nodes','edges','appUrl']);
  const nodes:Record<string,unknown>[]=[],ids=new Set<string>();
  if(graph.nodes.length<2||graph.nodes.length>24)return fail('Comparison requires 2–24 actions');
  for(const n of graph.nodes){
    if(!object(n)||n.type!=='action'||!id(n.id)||ids.has(n.id)||typeof n.action!=='string'||(n.label!==undefined&&!literal(n.label,128)))return fail('Invalid comparison node');
    ids.add(n.id);nodes.push(n);
  }
  if(graph.edges.length!==0){
    if(graph.edges.length!==nodes.length-1)return fail('Comparison requires complete ordered linear graph');
    for(let i=0;i<graph.edges.length;i++){
      const e=graph.edges[i];
      if(!object(e)||e.source!==nodes[i].id||e.target!==nodes[i+1].id)return fail('Invalid comparison edge order');
      keys(e,['source','target','id']);
    }
  }
  if(nodes.every(n=>browserActions.has(n.action as string))){
    let origin='';
    const steps=nodes.map((n,i):ComparisonStep=>{
      keys(n,['id','type','action','url','selector','value','label']);
      const url=n.url??'',selector=n.selector??'',value=n.value??'',kind=n.action as string;
      if(!literal(url,2048)||!literal(selector,64)||!literal(value))return fail('Invalid browser literal');
      if(i===0){if(kind!=='navigate'||selector||value)return fail('Comparison requires first navigate');origin=fixtureUrl(url,['/index','/redirect']);}
      else{
        if(url||kind==='navigate')return fail('Comparison disallows later navigation');
        if(['fill','click','assert:element'].includes(kind)){
          if(!selector.startsWith('#')||!id(selector.slice(1))||(kind!=='fill'&&value))return fail('Comparison requires simple #id selector');
        }else if(selector||!value)return fail('Invalid comparison assertion');
      }
      return {id:n.id as string,kind,url,selector,value};
    });
    if(!steps.at(-1)!.kind.startsWith('assert:'))return fail('Comparison requires terminal assertion');
    const plan={name,origin,steps};
    if(Buffer.byteLength(JSON.stringify(plan))>16384)return fail('Comparison plan too large');
    return {kind:'browser',nodes,plan};
  }
  if(!nodes.every(n=>n.action==='http:request'||n.action==='assert:response'))return fail('Comparison forbids mixed actions in one flow');
  let origin='',needAssertion=false;
  const normalized=nodes.map((n,i)=>{
    if(n.action==='http:request'){
      keys(n,['id','type','action','method','url','label']);
      if(n.method!=='GET'||needAssertion)return fail('Comparison API requires GET then assertions');
      const found=fixtureUrl(n.url,['/api','/api-first','/api-last','/api-fail']);
      if(origin&&origin!==found)return fail('Comparison API flow must stay on one fixture origin');
      origin=found;needAssertion=true;return {...n};
    }
    if(i===0||!origin)return fail('Comparison API assertion requires GET');
    keys(n,['id','type','action','assert','assertType','path','expected','label']);
    const kind=n.assert??n.assertType;
    if(n.assert!==undefined&&n.assertType!==undefined&&n.assert!==n.assertType)return fail('Conflicting assertion type');
    if(kind==='status'){
      if(n.path!==undefined||!Number.isInteger(n.expected)||Number(n.expected)<100||Number(n.expected)>599)return fail('Invalid status assertion');
    }else if(kind==='json:path'){
      if((n.path!=='$.ok'&&n.path!=='ok')||typeof n.expected!=='boolean')return fail('Comparison requires typed fixture JSON assertion');
    }else return fail('Comparison requires status or typed fixture JSON assertion');
    needAssertion=false;return {...n,assert:kind};
  });
  if(needAssertion)return fail('Comparison API requires terminal assertion');
  return {kind:'api',nodes:normalized};
}
function privateTemp():string{const dir=fs.mkdtempSync('/tmp/ghostrun-comparison-');fs.chmodSync(dir,0o700);return dir;}
function childEnv(dir:string):NodeJS.ProcessEnv{return {PATH:'/usr/bin:/bin',HOME:dir,TMPDIR:dir,XDG_CACHE_HOME:path.join(dir,'cache'),XDG_CONFIG_HOME:path.join(dir,'config'),LANG:'C.UTF-8'};}
function invoke(file:string,args:string[],dir:string,timeout:number):Promise<{code:number;stdout:string}>{
  return new Promise((resolve,reject)=>{
    execFile(file,args,{cwd:dir,env:childEnv(dir),timeout,maxBuffer:256*1024,encoding:'utf8',windowsHide:true},(error,stdout)=>{
      if(!error)resolve({code:0,stdout});
      else if(typeof error.code==='number'&&error.code===1&&!error.killed)resolve({code:1,stdout});
      else reject(new Error('Comparison executable failed or timed out'));
    });
  });
}
function png(data:Buffer):Buffer{
  if(data.length<24||data.length>pngLimit||!data.subarray(0,8).equals(magic)||data.toString('ascii',12,16)!=='IHDR'||data.readUInt32BE(16)!==800||data.readUInt32BE(20)!==600)return fail('Invalid comparison PNG');
  return data;
}
function wispScreenshot(root:string,rel:unknown):Buffer|undefined{
  if(rel==='')return undefined;
  if(typeof rel!=='string'||!/^wisphelm-[0-9a-f]{32}\/failure\.png$/.test(rel))return fail('Invalid Wisphelm screenshot path');
  const file=path.join(root,rel),dir=path.dirname(file);
  if(!fs.lstatSync(dir).isDirectory()||fs.realpathSync(dir)!==dir||(fs.statSync(dir).mode&0o077)!==0||fs.realpathSync(file)!==file)return fail('Unsafe Wisphelm evidence');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{
    const st=fs.fstatSync(fd);if(!st.isFile()||st.size>pngLimit||(st.mode&0o777)!==0o600)return fail('Unsafe Wisphelm PNG');
    const data=Buffer.alloc(st.size);let off=0;
    while(off<data.length){const n=fs.readSync(fd,data,off,data.length-off,off);if(n<=0)return fail('Truncated PNG');off+=n;}
    if(fs.fstatSync(fd).size!==st.size)return fail('PNG changed');return png(data);
  }finally{fs.closeSync(fd);}
}
function step(s:ComparisonStep,i:number,status:ComparisonStepResult['status'],durationMs=0,error=''):ComparisonStepResult{
  return {index:i+1,id:s.id,action:s.kind,status,durationMs:Math.max(0,Math.floor(durationMs)),httpStatus:0,error};
}
function failure(plan:ComparisonPlan,error:string,start:number):ComparisonResult{
  return {name:plan.name,passed:false,error,durationMs:Math.max(0,Date.now()-start),steps:plan.steps.map((s,i)=>step(s,i,i===0?'failed':'skipped',0,i===0?error:'Previous step failed'))};
}
function verifyWisp(plan:ComparisonPlan,v:unknown,code:number,root:string):ComparisonResult{
  if(!object(v)||v.name!==plan.name||typeof v.passed!=='boolean'||typeof v.error!=='string'||!Number.isSafeInteger(v.durationMs)||Number(v.durationMs)<0||!Array.isArray(v.steps)||v.steps.length!==plan.steps.length)return fail('Invalid Wisphelm result');
  keys(v,['name','passed','error','durationMs','steps','screenshot']);
  let failed=false;
  const steps=v.steps.map((x,i):ComparisonStepResult=>{
    if(!object(x)||x.index!==i+1||x.id!==plan.steps[i].id||x.action!==plan.steps[i].kind||x.httpStatus!==0||!Number.isSafeInteger(x.durationMs)||Number(x.durationMs)<0||typeof x.error!=='string')return fail('Invalid Wisphelm step evidence');
    keys(x,['index','id','action','status','durationMs','httpStatus','error']);
    if(failed){if(x.status!=='skipped'||!x.error)return fail('Invalid skipped evidence');}
    else if(x.status==='failed'){if(!x.error)return fail('Missing failed evidence');failed=true;}
    else if(x.status!=='passed'||x.error)return fail('Invalid passed evidence');
    return {index:i+1,id:x.id as string,action:x.action as string,status:x.status as ComparisonStepResult['status'],durationMs:Number(x.durationMs),httpStatus:0,error:x.error};
  });
  if(v.passed===failed||(v.passed?code!==0||v.error!==''||v.screenshot!=='':code!==1||!v.error))return fail('Wisphelm verdict mismatch');
  return {name:plan.name,passed:v.passed,error:v.error,durationMs:Number(v.durationMs),steps,screenshot:wispScreenshot(root,v.screenshot)};
}
export async function executeComparisonBrowser(plan:ComparisonPlan,options:ComparisonOptions,action:(p:Page,s:ComparisonStep)=>Promise<void>):Promise<ComparisonResult>{
  const start=Date.now(),root=privateTemp();
  if(options.driver!=='playwright-pinned'){
    try{
      const version=await invoke(options.wisphelm,['--version'],root,4000);
      if(version.code!==0||version.stdout.trim()!==(options.driver==='wisphelm-v0.0.3'?'0.0.3':'0.0.4'))return failure(plan,'Wisphelm version mismatch',start);
      const reply=await invoke(options.wisphelm,['owned-flow',options.chrome,root,JSON.stringify(plan)],root,45000);
      return verifyWisp(plan,JSON.parse(reply.stdout),reply.code,root);
    }catch{return failure(plan,'Wisphelm unavailable or invalid evidence',start);}
  }
  const steps:ComparisonStepResult[]=[];let browser:Browser|undefined,ctx:BrowserContext|undefined,p:Page|undefined;
  let blocked=false,error='',screenshot:Buffer|undefined,documentRequested=false;const target=plan.steps[0].url;
  try{
    const version=await invoke(options.chrome,['--version'],root,4000);
    if(version.code!==0||version.stdout.trim()!=='Google Chrome for Testing '+comparisonChromeVersion)return failure(plan,'Pinned Chromium version mismatch',start);
    browser=await chromium.launch({headless:true,chromiumSandbox:true,executablePath:options.chrome,timeout:15000,env:childEnv(root)});
    ctx=await browser.newContext({serviceWorkers:'block',acceptDownloads:false,viewport:{width:800,height:600},deviceScaleFactor:1});
    await ctx.route('**/*',async route=>{
      const req=route.request(),url=req.url(),kind=req.resourceType();let accepted=false;
      if(!blocked&&req.method()==='GET'&&!req.redirectedFrom()){
        if(!documentRequested&&kind==='document'&&url===target){documentRequested=true;accepted=true;}
        else if(documentRequested&&(kind==='other'||kind==='image')&&url===plan.origin+'/favicon.ico')accepted=true;
      }
      if(!accepted){blocked=true;await route.abort().catch(()=>{});return;}
      try{
        const resp=await route.fetch({maxRedirects:0,timeout:5000});
        if((resp.status()>=300&&resp.status()<400)||(kind==='document'&&!resp.ok())){blocked=true;await route.abort();return;}
        await route.fulfill({response:resp});
      }catch{blocked=true;await route.abort().catch(()=>{});}
    });
    await ctx.routeWebSocket('**/*',async ws=>{blocked=true;await ws.close().catch(()=>{});});
    p=await ctx.newPage();p.setDefaultTimeout(3000);p.on('popup',async popup=>{blocked=true;await popup.close().catch(()=>{});});
    for(const [i,s] of plan.steps.entries()){
      if(error){steps.push(step(s,i,'skipped',0,'Previous step failed'));continue;}
      const began=Date.now();
      try{
        if(blocked)fail('Fixture origin policy violated');
        await action(p,s);
        if(blocked||!documentRequested||p.url()!==target||ctx.pages().length!==1)fail('Fixture origin policy violated');
        steps.push(step(s,i,'passed',Date.now()-began));
      }catch{
        error=blocked?'Fixture origin policy violated':'Browser step failed: '+s.kind;
        steps.push(step(s,i,'failed',Date.now()-began,error));
        if(!blocked&&s.kind!=='navigate'&&p.url()===target){try{screenshot=png(await p.screenshot({timeout:3000}));}catch{/* capture optional */}}
      }
    }
  }catch{error='Pinned Playwright browser unavailable or setup failed';}
  finally{
    if(ctx)try{await ctx.close();}catch{error=error||'Playwright cleanup failed';}
    if(browser)try{await browser.close();}catch{error=error||'Playwright cleanup failed';}
  }
  if(!steps.length)return failure(plan,error||'No browser steps executed',start);
  if((blocked||error)&&!steps.some(s=>s.status==='failed')){const last=steps.at(-1)!;last.status='failed';last.error=error||'Fixture origin policy violated';error=last.error;screenshot=undefined;}
  if(blocked)screenshot=undefined;
  return {name:plan.name,passed:!error&&!blocked,error:error||(blocked?'Fixture origin policy violated':''),durationMs:Date.now()-start,steps,screenshot};
}

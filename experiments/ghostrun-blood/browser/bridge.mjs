// Trusted explicit Playwright adapter for the Blood prototype. Synthetic loopback only.
import { chromium } from 'playwright';
import { writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { execFileSync } from 'node:child_process';

const fail = (msg) => { throw new Error(msg); };
const allowed = new Set(['navigate','click','fill','assert:text','assert:title','assert:url','assert:element']);
function validate(plan) {
  if (!plan || typeof plan.name !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(plan.origin) || !Array.isArray(plan.steps) || plan.steps.length < 2 || plan.steps.length > 24) fail('Invalid browser plan');
  if (new URL(plan.origin).origin !== plan.origin) fail('Invalid loopback origin');
  if (plan.steps[0].kind !== 'navigate' || !plan.steps.at(-1).kind.startsWith('assert:')) fail('Missing navigate or assertion');
  const ids=new Set();
  for (const s of plan.steps) {
    if (typeof s.id!=='string' || !s.id || ids.has(s.id) || !allowed.has(s.kind)) fail('Invalid browser step');
    ids.add(s.id);
    for(const k of ['url','selector','value']) if(typeof s[k]!=='string' || s[k].length>2048 || s[k].includes('{{')) fail('Invalid literal value');
    if(s.kind==='navigate' && new URL(s.url).origin!==plan.origin) fail('Navigation outside fixture');
    if(['click','fill','assert:element'].includes(s.kind) && !s.selector) fail('Missing selector');
    if(['assert:text','assert:title','assert:url'].includes(s.kind) && !s.value) fail('Empty assertion');
  }
}
async function execute(plan, screenshotPath) {
  validate(plan);
  const start=performance.now(), steps=[];
  let browser, context, page, failure='', screenshot='', blocked=false;
  const stepResult=(s,i,status,error='',beg=performance.now())=>({index:i+1,id:s.id,action:s.kind,status,durationMs:Math.max(0,Math.floor(performance.now()-beg)),httpStatus:0,error});
  try {
    const pinned=process.env.GHOSTRUN_BLOOD_PINNED_CHROME;
    if(pinned && (!pinned.startsWith('/') || basename(pinned)!=='chrome-headless-shell' ||
       !/^Google Chrome for Testing 159\.0\.8154\.112\s*$/.test(execFileSync(pinned,['--version'],{encoding:'utf8',timeout:3000,maxBuffer:4096})))) fail('Wrong trusted pinned Chromium');
    browser=await chromium.launch({headless:true,timeout:15000,...(pinned?{executablePath:pinned,chromiumSandbox:true}:{})});
    context=await browser.newContext({serviceWorkers:'block',acceptDownloads:false,...(pinned?{viewport:{width:800,height:600},deviceScaleFactor:1}:{})});
    await context.route('**/*',async route=>{
      let ok=false;
      try{ok=new URL(route.request().url()).origin===plan.origin;}catch{}
      if(!ok){blocked=true;await route.abort();return;}
      // Inspect the single-hop response before giving it to Chromium. In particular,
      // never let a redirect chain reach another origin through route.continue().
      try {
        const response=await route.fetch({maxRedirects:0,timeout:5000});
        if(response.status()>=300 && response.status()<400){blocked=true;await route.abort();return;}
        await route.fulfill({response});
      } catch {blocked=true;await route.abort().catch(()=>{});}
    });
    await context.routeWebSocket('**/*',async ws=>{blocked=true;await ws.close();});
    page=await context.newPage();
    page.setDefaultTimeout(3000);
    page.on('popup',async popup=>{blocked=true;await popup.close().catch(()=>{});});
    for (const [i,s] of plan.steps.entries()) {
      if(failure) {steps.push(stepResult(s,i,'skipped','Previous step failed'));continue;}
      const begin=performance.now();
      try {
        if(blocked) fail('Blocked non-fixture request');
        switch(s.kind) {
          case 'navigate': { const response=await page.goto(s.url,{waitUntil:'domcontentloaded',timeout:5000}); if(!response || !response.ok()) fail('Navigation failed'); break; }
          case 'click': await page.locator(s.selector).click({timeout:3000}); break;
          case 'fill': await page.locator(s.selector).fill(s.value,{timeout:3000}); break;
          case 'assert:text': await page.getByText(s.value,{exact:false}).first().waitFor({state:'visible',timeout:3000}); break;
          case 'assert:element': await page.locator(s.selector).waitFor({state:'visible',timeout:3000}); break;
          case 'assert:title': if(!(await page.title()).toLowerCase().includes(s.value.toLowerCase())) fail('Title assertion failed'); break;
          case 'assert:url': if(!page.url().includes(s.value)) fail('URL assertion failed'); break;
        }
        if(blocked || new URL(page.url()).origin!==plan.origin || context.pages().length!==1) fail('Fixture origin policy violated');
        steps.push(stepResult(s,i,'passed','',begin));
      } catch {
        failure=`Browser step failed: ${s.kind}`;
        steps.push(stepResult(s,i,'failed',failure,begin));
        if(page && !blocked && new URL(page.url()).origin===plan.origin) {
          try {const bytes=await page.screenshot({timeout:3000});if(bytes.length<=5*1024*1024){await writeFile(screenshotPath,bytes,{flag:'wx',mode:0o600});screenshot=basename(screenshotPath);}}catch{}
        }
      }
    }
  } catch {
    failure='Browser unavailable or adapter setup failed';
    for(const [i,s] of plan.steps.entries()) steps.push(stepResult(s,i,i===0?'failed':'skipped',i===0?failure:'Previous step failed'));
  } finally {
    if(context) await context.close().catch(()=>{});
    if(browser) await browser.close().catch(()=>{});
  }
  // Late disallowed requests are never rewritten as a passing gate.
  if(blocked && !failure){failure='Fixture origin policy violated';if(steps.length){steps.at(-1).status='failed';steps.at(-1).error=failure;}}
  return {name:plan.name,passed:!failure,error:failure,durationMs:Math.max(0,Math.floor(performance.now()-start)),steps,screenshot};
}
try {
  if (process.argv.length!==4) fail('Expected validated plan JSON and new screenshot path');
  const result=await execute(JSON.parse(process.argv[2]),process.argv[3]);
  process.stdout.write(JSON.stringify(result)+'\n');
  process.exitCode=result.passed?0:1;
} catch {
  process.stderr.write('Browser bridge refused invalid input\n');
  process.exitCode=2;
}

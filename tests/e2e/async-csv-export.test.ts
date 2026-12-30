import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';

const cli = resolve('ghostrun.js');
const project = mkdtempSync(join(tmpdir(), 'ghostrun-async-csv-'));
const home = join(project, 'home');
const gr = join(project, '.ghostrun');
mkdirSync(gr, { recursive: true });
mkdirSync(home, { recursive: true });
const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? (process.platform === 'darwin'
  ? join(homedir(), 'Library', 'Caches', 'ms-playwright')
  : process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'ms-playwright')
    : join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'ms-playwright'));
const hasBrowser = existsSync(chromium.executablePath());
const actual = 'jane.smith@example.test';
const wrong = 'jane.smyth@example.test';
const server = createServer((req,res) => {
  if(req.url==='/fixture.css') {
    res.setHeader('Content-Type','text/css');
    res.end('#public {position:absolute;left:20px;top:100px;width:200px;height:40px;background:#16a34a} #private {position:absolute;left:20px;top:160px;width:200px;height:40px;background:#dc2626}');
    return;
  }
  if(req.url?.startsWith('/fixture.js')) {
    res.setHeader('Content-Type','text/javascript');
    const wrongCase=req.url.includes('wrong');
    res.end(`window.expected = ${JSON.stringify(wrongCase ? wrong : actual)};
      document.querySelector('#export').onclick = () => setTimeout(() => {
        const url=URL.createObjectURL(new Blob([${JSON.stringify('email\n'+actual+'\n')}], {type:'text/csv'}));
        if (location.pathname==='/download') { const a=document.createElement('a'); a.href=url; a.download='contacts.csv'; document.body.appendChild(a); a.click(); }

      }, 300);`);
    return;
  }
  res.setHeader('Content-Type','text/html');
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self';");
  // Synthetic email is visible in the fixture so the screenshot can test masking.
  res.end(`<!doctype html><title>CSV fixture</title>
  <link rel="stylesheet" href="/fixture.css"><button id="export">Export</button><div id="public">Public heading</div><div id="private">${actual}</div><script src="/fixture.js?${req.url === '/wrong' ? 'wrong' : 'correct'}"></script>`);
});
function invoke(args: string[]) {
  return new Promise<{code:number;stdout:string;stderr:string}>((ok,fail) => {
    execFile(process.execPath, [cli,...args], { cwd:project, timeout:60000,
      env:{ PATH:process.env.PATH || '', HOME:home, USERPROFILE:home, PLAYWRIGHT_BROWSERS_PATH:cache, NO_COLOR:'1', CI:'true' }
    }, (err,stdout,stderr) => {
      if (err && typeof err.code !== 'number') { fail(err); return; }
      ok({code:err ? Number(err.code) : 0,stdout,stderr});
    });
  });
}
function config(allow: boolean) {
  writeFileSync(join(gr,'config.json'),JSON.stringify({version:'1.0',interactionMode:'auto',policies:{allowPageScripts:allow,allowAiInCi:'off'}}));
}
let origin: string;
async function importFlow(name: string, route: string, expectedExpression: string, wait = 'Boolean(window.csvPayload)', timeoutMs = 5000) {
  const nodes = [
    {id:'go',type:'action',action:'navigate',url:origin+route},
    {id:'capture',type:'action',action:'eval',value:`const orig = URL.createObjectURL;
      URL.createObjectURL = function(blob) { blob.text().then(text => window.csvPayload = text); return orig.call(URL,blob); };`},
    {id:'click',type:'action',action:'click',selector:'#export'},
    {id:'wait',type:'action',action:'wait:condition',value:wait,timeoutMs},
    {id:'compare',type:'action',action:'eval',label:'CSV comparison',value:
      `if (!window.csvPayload) throw Error('CSV assertion: no export payload captured');
      const actual = window.csvPayload.trim().split('\\n')[1]; const expected = ${expectedExpression};
      if (actual !== expected) throw Error('CSV assertion: expected ' + expected + ' but got ' + actual);`},
  ];
  const file = join(project,name+'.json');
  writeFileSync(file,JSON.stringify({version:'1.0.0',flow:{name,graph:{nodes,edges:nodes.slice(1).map((n,i)=>({source:nodes[i].id,target:n.id}))}}}));
  const result=await invoke(['flow:import',file]);
  expect(result.code,result.stdout+result.stderr).toBe(0);
}
describe.skipIf(!hasBrowser && process.env.CI !== 'true')('delayed Blob export through actual CLI', () => {
  beforeAll(async () => {
    expect(hasBrowser, 'CI must install the Playwright Chromium browser').toBe(true);
    await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
    origin='http://127.0.0.1:'+(server.address() as {port:number}).port;
    config(true);
    await importFlow('correct','/correct','window.expected');
    await importFlow('incorrect','/wrong','window.expected');
    await importFlow('private-correct','/correct',JSON.stringify(actual));
    await importFlow('private-incorrect','/wrong',JSON.stringify(wrong));
    await importFlow('timeout','/correct','window.expected','false',100);
  },60000);
  afterAll(async () => { if(server.listening) await new Promise<void>(r=>server.close(()=>r())); });
  it.each([
    ['correct',false,true],['correct',true,true],['incorrect',false,false],['incorrect',true,false],
    ['private-correct',false,true],['private-incorrect',false,false],
  ] as const)('%s no-screenshots=%s', async (name,noScreenshots,pass) => {
    const result=await invoke(['run',name,'--ci','--no-ai','--output','json','--reporter','junit',...(noScreenshots?['--no-screenshots']:[])]);
    expect(result.code,result.stdout+result.stderr).toBe(pass?0:1);
    const report=JSON.parse(result.stdout);
    expect(report.passed).toBe(pass);
    expect(report.steps).toHaveLength(5);
    expect(report.steps.slice(0,4).every((s:{status:string})=>s.status==='passed')).toBe(true);
    expect(report.steps[4].name).toBe('CSV comparison');
    expect(report.steps[4].status).toBe(pass?'passed':'failed');
    const shouldCapture=!noScreenshots;
    expect(report.steps.every((s:{screenshotPath:string|null})=>Boolean(s.screenshotPath)===shouldCapture)).toBe(true);
    const evidence = join(gr,'runs',report.runId);
    const texts=[result.stdout,result.stderr,readFileSync(report.junitPath,'utf8'),
      ...readdirSync(evidence).filter(f=>/\.(json|jsonl|html)$/.test(f)).map(f=>readFileSync(join(evidence,f),'utf8'))];
    for(const text of texts) { expect(text).not.toContain(actual); expect(text).not.toContain(wrong); }
    if(!pass) {
      expect(report.steps[4].errorMessage).toContain('masked email operands differ at character index 7');
      expect(readFileSync(report.junitPath,'utf8')).toContain('masked email operands differ at character index 7');
      expect(readFileSync(join(evidence,'report.html'),'utf8')).toContain('masked email operands differ at character index 7');
    }
  },60000);
  it.each([true,false])('built-in CSV capture under strict CSP; screenshots=%s',async(capture)=>{
    config(false);
    const name='builtin-'+capture;
    const nodes=[
      {id:'go',type:'action',action:'navigate',url:origin+(capture?'/download':'/correct')},
      {id:'capture',type:'action',action:'capture:download',selector:'#export',timeoutMs:5000},
      {id:'compare',type:'action',action:'assert:csv',headers:['email'],rows:[[actual]]},
    ];
    const file=join(project,name+'.json');
    writeFileSync(file,JSON.stringify({version:'1.0.0',flow:{name,graph:{nodes,edges:nodes.slice(1).map((n,i)=>({source:nodes[i].id,target:n.id}))}}}));
    expect((await invoke(['flow:import',file])).code).toBe(0);
    const result=await invoke(['run',name,'--ci','--no-ai','--output','json',...(!capture?['--no-screenshots']:[])]);
    expect(result.code,result.stdout+result.stderr).toBe(0);
    const steps = JSON.parse(result.stdout).steps;
    expect(steps.every((s:{status:string})=>s.status==='passed')).toBe(true);
    if(capture){
      const image=PNG.sync.read(readFileSync(steps[steps.length-1].screenshotPath));
      const pixel=(x:number,y:number)=>Array.from(image.data.subarray(4*(y*image.width+x),4*(y*image.width+x)+3));
      expect(pixel(210,130)).toEqual([22,163,74]); // public region remains
      expect(pixel(210,190)).toEqual([31,41,55]); // private email masked
    }

    expect(result.stdout+result.stderr).not.toContain(actual);
    config(true);
  },60000);
  it('times out deterministically rather than starting comparison',async()=>{
    const result=await invoke(['run','timeout','--ci','--no-ai','--no-screenshots','--output','json']);
    expect(result.code).toBe(1);
    const report=JSON.parse(result.stdout);
    expect(report.steps).toHaveLength(4);
    expect(report.steps[3].errorMessage).toContain('wait:condition failed');
  },60000);
});

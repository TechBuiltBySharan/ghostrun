/** Built CLI with a disposable home, project and loopback-only synthetic form. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { DatabaseManager } from '../../packages/database/src/manager';

const root = resolve(__dirname, '../..');
const cwd = mkdtempSync(join(tmpdir(), 'ghostrun-vars-'));
const gr = join(cwd, '.ghostrun');
const home = join(cwd, 'home');
const cache = process.env.PLAYWRIGHT_BROWSERS_PATH ?? (process.platform === 'darwin'
  ? join(homedir(), 'Library', 'Caches', 'ms-playwright')
  : process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'ms-playwright')
    : join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'ms-playwright'));
let origin: string;
let flowId: string;
let dynamicId: string;
let failedId: string;
const seen: string[] = [];
const syntheticPassword = 'secret-fixture-D2x9-!x';
const server = createServer((req, res) => {
  if (req.url === '/submit') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      seen.push(body);
      res.end('ok');
    });
    return;
  }
  if (req.url === '/dynamic') {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ token: syntheticPassword, value: 'from-response' }));
    return;
  }
  res.setHeader('Content-Type', 'text/html');
  res.end(`<!doctype html><title>Var Fixture</title>
    <input id="email" oninput="fetch('/submit',{method:'POST',body:this.value}).then(()=>document.querySelector('#state').textContent='sent')">
    <label id="state"></label>`);
});
function cli(args: string[], values: Record<string,string> = {}) {
  return new Promise<{code:number;stdout:string;stderr:string}>((ok, fail) => {
    execFile(process.execPath, [join(root,'ghostrun.js'), ...args], {
      cwd, timeout: 60_000,
      env: { PATH: process.env.PATH || '', HOME: home, USERPROFILE: home, PLAYWRIGHT_BROWSERS_PATH: cache, NO_COLOR: '1', CI: 'true', ...values },
    }, (err, stdout, stderr) => {
      if (err && typeof err.code !== 'number') { fail(err); return; }
      ok({ code: err ? Number(err.code) : 0, stdout, stderr });
    });
  });
}
function config() {
  writeFileSync(join(gr,'config.json'), JSON.stringify({ version:'1.0', interactionMode:'auto', policies:{ allowAiInCi:'off', allowAutoRepairApply:false } }));
}
function profile(vars: Record<string,string>) {
  writeFileSync(join(gr,'profiles','qa.json'), JSON.stringify({ name:'qa',variables:vars,auth:{strategy:'none'} }));
}
function dotenv(text: string) { writeFileSync(join(cwd,'.ghostrun.env'),text); }
function result(out: {stdout:string}) { return JSON.parse(out.stdout.split('\n').find(line => line.startsWith('{'))!); }
function graph(nodes: Array<Record<string,unknown>>) {
  return { nodes: nodes.map((n,i) => ({ id:String(i+1),type:'action',...n })), edges:nodes.slice(1).map((_,i)=>({source:String(i+1),target:String(i+2)})) };
}

beforeAll(async () => {
  await new Promise<void>(r => server.listen(0,'127.0.0.1',r));
  origin = 'http://127.0.0.1:' + (server.address() as {port:number}).port;
  mkdirSync(join(gr,'data'),{recursive:true});
  mkdirSync(join(gr,'profiles'),{recursive:true});
  mkdirSync(home,{recursive:true});
  config(); profile({});
  const db = new DatabaseManager({dbPath:join(gr,'data','ghostrun.db'),screenshotsPath:join(gr,'screenshots'),sessionsPath:join(gr,'sessions')});
  flowId = db.createFlow({name:'Variables fixture',graph:graph([
    {action:'navigate',url:origin},
    {action:'fill',selector:'#email',value:'{{QA_EMAIL}}'},
    {action:'wait:text',value:'sent'},
  ])}).id;
  dynamicId = db.createFlow({name:'Dynamic fixture',graph:graph([
    {action:'http:request',url:origin+'/dynamic',extract:{QA_TOKEN:'$.token',DYNAMIC:'$.value'}},
    {action:'set:variable',variable:'COPY',value:'{{DYNAMIC}}'},
    {action:'assert:response',assert:'json:path',path:'$.value',expected:'{{COPY}}'},
    {action:'assert:response',assert:'json:path',path:'$.token',expected:'{{QA_TOKEN}}'},
  ])}).id;
  failedId = db.createFlow({name:'Secret failure fixture',graph:graph([
    {action:'http:request',url:origin+'/dynamic',extract:{QA_TOKEN:'$.token'}},
    {action:'assert:response',assert:'json:path',path:'$.value',expected:'{{QA_TOKEN}}'},
  ])}).id;
  const suite = db.createSuite({name:'variable-suite'});
  db.addFlowToSuite(suite.id,flowId);
  db.close();
});
afterAll(async () => { if (server.listening) await new Promise<void>(r=>server.close(()=>r())); });

describe('actual GhostRun variable policy', () => {
  it('resolves process, dotenv, profile and CLI values in order, and masks secret-bearing screenshots', async () => {
    const processValue = 'process@example.test', fileValue = 'dotenv@example.test';
    const profileValue = 'profile@example.test', cliValue='cli@example.test';
    const scenario = async (expected: string, extra: string[]=[]) => {
      const before=seen.length;
      const out=await cli(['run',flowId,'--ci','--no-ai','--output','json',...extra],{QA_EMAIL:processValue});
      expect(out.code,out.stdout+out.stderr).toBe(0);
      const report=result(out);
      expect(report.passed).toBe(true);
      expect(report.steps.every((s:{screenshotPath?:string}) => Boolean(s.screenshotPath) && existsSync(s.screenshotPath!))).toBe(true);
      expect(seen.slice(before)).toEqual([expected]);
      expect(out.stdout+out.stderr).not.toContain(expected);
    };
    dotenv(''); profile({}); await scenario(processValue);
    dotenv('QA_EMAIL='+fileValue); await scenario(fileValue);
    profile({QA_EMAIL:profileValue}); await scenario(profileValue,['--profile','qa']);
    await scenario(cliValue,['--profile','qa','--var','QA_EMAIL='+cliValue]);
  },120_000);

  it('fails unresolved step before typing, including suite entry point', async () => {
    dotenv(''); profile({});
    const before=seen.length;
    const out=await cli(['run',flowId,'--ci','--no-ai','--output','json']);
    expect(out.code,out.stdout+out.stderr).toBe(1);
    const report=result(out);
    expect(report.passed).toBe(false);
    expect(report.steps).toHaveLength(2);
    expect(report.steps[1]).toMatchObject({status:'failed',errorMessage:'Unresolved variable: QA_EMAIL'});
    expect(seen.length).toBe(before);
    const suite=await cli(['suite:run','variable-suite','--ci','--no-ai','--output','json']);
    expect(suite.code,suite.stdout+suite.stderr).toBe(1);
    expect(suite.stdout).toContain('Unresolved variable: QA_EMAIL');
    expect(seen.length).toBe(before);
  },60_000);


  it('uses the same precedence and exact failure through actual MCP run_flow', async () => {
    dotenv('QA_EMAIL=file@example.test'); profile({});
    const before=seen.length;
    const transport=new StdioClientTransport({
      command: process.execPath, args:[join(root,'mcp-server.js')], cwd,
      env:{PATH:process.env.PATH || '',HOME:home,USERPROFILE:home,PLAYWRIGHT_BROWSERS_PATH:cache,NO_COLOR:'1',CI:'true'},
    });
    const client=new Client({name:'variables-test',version:'1.0.0'},{capabilities:{}});
    try {
      await client.connect(transport);
      const supplied='mcp@example.test';
      const pass=await client.callTool({name:'run_flow',arguments:{flowId,vars:{QA_EMAIL:supplied}}});
      const text=JSON.stringify(pass);
      expect(text).not.toContain(supplied);
      expect(JSON.parse((pass.content as Array<{text:string}>)[0].text).status).toBe('passed');
      expect(seen.slice(before)).toEqual([supplied]);
      dotenv('');
      const fail=await client.callTool({name:'run_flow',arguments:{flowId}});
      expect(JSON.stringify(fail)).toContain('Unresolved variable: QA_EMAIL');
      expect(JSON.parse((fail.content as Array<{text:string}>)[0].text).status).toBe('failed');
      expect(seen.slice(before)).toEqual([supplied]);
    } finally { await client.close(); }
  },120_000);

  it('preserves dynamic extraction and masks secret response values in text, JSON, JUnit and persisted evidence', async () => {
    const pass=await cli(['run',dynamicId,'--ci','--no-ai','--output','json']);
    expect(pass.code,pass.stdout+pass.stderr).toBe(0);
    expect(result(pass).extractedData).toMatchObject({QA_TOKEN:'[REDACTED]',DYNAMIC:'from-response',COPY:'from-response'});
    expect(pass.stdout+pass.stderr).not.toContain(syntheticPassword);
    const xml=join(cwd,'failure.xml');
    const fail=await cli(['run',failedId,'--ci','--no-ai','--reporter','junit','--output',xml]);
    expect(fail.code,fail.stdout+fail.stderr).toBe(1);
    expect(fail.stdout+fail.stderr).not.toContain(syntheticPassword);
    expect(readFileSync(xml,'utf8')).not.toContain(syntheticPassword);
    const db=new DatabaseManager({dbPath:join(gr,'data','ghostrun.db'),screenshotsPath:join(gr,'screenshots'),sessionsPath:join(gr,'sessions')});
    const record=db.listRuns(failedId,1)[0];
    expect(record.errorMessage).toContain('[REDACTED]');
    expect(JSON.stringify(db.getApiResponses(record.id))).not.toContain(syntheticPassword);
    const evidenceDir=join(gr,'runs',record.id);
    for (const file of readdirSync(evidenceDir).filter(f=>/\.(json|jsonl|html)$/.test(f))) expect(readFileSync(join(evidenceDir,file),'utf8')).not.toContain(syntheticPassword);
    db.close();
  },60_000);
});

/** Exercise the built CLI and MCP server with a loopback app and a fake model endpoint. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseManager } from '../../packages/database/src/manager';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = resolve(__dirname, '../..');
const workspace = mkdtempSync(join(tmpdir(), 'ghostrun-suite-'));
const project = join(workspace, '.ghostrun');
const configPath = join(project, 'config.json');
const dbPath = join(project, 'data', 'ghostrun.db');
const cli = join(root, 'ghostrun.js');
// Keep the Playwright binary cache from the real CI/test environment while
// isolating GhostRun's HOME. Otherwise changing HOME hides installed browsers.
const browsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH ?? (
  process.platform === 'darwin' ? join(homedir(), 'Library', 'Caches', 'ms-playwright')
    : process.platform === 'win32' ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'ms-playwright')
      : join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'ms-playwright')
);
let origin: string;
let aiRequests = 0;
let selectorFlowId: string;
let originalGraph: string;
const server = createServer((req, res) => {
  if (req.url === '/api/tags' || req.url === '/v1/chat/completions') {
    aiRequests++;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(req.url === '/api/tags'
      ? { models: [{ name: 'fixture-model' }] }
      : { choices: [{ message: { content: '#exists' } }] }));
    return;
  }
  if (req.url === '/health') {
    res.setHeader('Content-Type', 'application/json');
    res.end('{"ok":true}');
    return;
  }
  res.setHeader('Content-Type', 'text/html');
  res.end('<!doctype html><title>Fixture</title><button id="exists">Example button</button>');
});

function config(policy: 'off' | 'summary-only' = 'off'): void {
  writeFileSync(configPath, JSON.stringify({
    version: '1.0', interactionMode: 'auto',
    policies: { allowAiInCi: policy, allowAutoRepairApply: true, requireApprovalForFlowMutation: false },
  }));
}

function env(): Record<string, string> {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter((p): p is [string, string] => typeof p[1] === 'string')),
    HOME: workspace, USERPROFILE: workspace, PLAYWRIGHT_BROWSERS_PATH: browsersPath, ANTHROPIC_API_KEY: '',
    GHOSTRUN_AI_PROVIDER: 'ollama', GHOSTRUN_OLLAMA_URL: origin,
    GHOSTRUN_OLLAMA_MODEL: 'fixture-model', GHOSTRUN_QUIET: '1',
  };
}

function run(args: string[], extraEnv: Record<string,string> = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolveRun, reject) => {
    execFile(process.execPath, [cli, ...args], { cwd: workspace, env: {...env(),...extraEnv}, timeout: 60_000 },
      (err, stdout, stderr) => {
        if (err && typeof err.code !== 'number') { reject(err); return; }
        resolveRun({ code: err ? Number(err.code) : 0, stdout, stderr });
      });
  });
}

function evidence(result: { runId: string }): { ci: boolean; status: string } {
  return JSON.parse(readFileSync(join(project, 'runs', result.runId, 'manifest.json'), 'utf8'));
}

beforeAll(async () => {
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('Fixture server did not start');
  origin = 'http://127.0.0.1:' + address.port;
  mkdirSync(join(project, 'data'), { recursive: true });
  mkdirSync(join(project, 'screenshots'), { recursive: true });
  mkdirSync(join(project, 'sessions'), { recursive: true });
  config();
  const db = new DatabaseManager({ dbPath, screenshotsPath: join(project, 'screenshots'), sessionsPath: join(project, 'sessions') });
  const apiFlow = (name: string, expected: number) => db.createFlow({ name, graph: {
    nodes: [
      { id: 'get', type: 'action', action: 'http:request', method: 'GET', url: origin + '/health' },
      { id: 'assert', type: 'action', action: 'assert:response', assertType: 'status', expected },
    ], edges: [{ source: 'get', target: 'assert' }],
  } });
  const pass = apiFlow('Healthy', 200);
  const fail = apiFlow('Wrong status <&>', 201);
  const noop = db.createFlow({ name: 'No executable steps', graph: { nodes: [{ id: 'start', type: 'start' }], edges: [] } });
  const selector = db.createFlow({ name: 'Missing selector', graph: {
    appUrl: origin, nodes: [
      { id: 'n1', type: 'action', action: 'navigate', url: origin },
      { id: 'n2', type: 'action', action: 'click', label: 'Click Example button', selector: '#missing' },
    ], edges: [{ source: 'n1', target: 'n2' }],
  } });
  selectorFlowId = selector.id;
  originalGraph = db.getFlow(selector.id)!.graph;
  for (const [name, ids] of [
    ['empty', []], ['pass', [pass.id]], ['mixed', [pass.id, fail.id]], ['noop', [noop.id]], ['selector', [selector.id]],
  ] as Array<[string, string[]]>) {
    const suite = db.createSuite({ name });
    for (const id of ids) db.addFlowToSuite(suite.id, id);
  }
  db.close();
});

afterAll(async () => {
  await new Promise<void>(r => server.close(() => r()));
});

describe('suite QA gate', () => {
  it('discovers SQLite suites with CLI parity, package version and validated MCP aliases', async () => {
    const transport = new StdioClientTransport({ command: process.execPath, args:[join(root,'mcp-server.js')],cwd:workspace,env:env() });
    const client=new Client({name:'suite-discovery-test',version:'1.0.0'},{capabilities:{}});
    try {
      await client.connect(transport);
      const {version}=JSON.parse(readFileSync(join(root,'package.json'),'utf8')) as {version:string};
      const cliVersion=await run(['--version']); expect(cliVersion.code,cliVersion.stderr).toBe(0); expect(cliVersion.stdout.trim()).toBe(version);
      expect(client.getServerVersion()).toMatchObject({name:'ghostrun',version});
      const {tools}=await client.listTools();
      expect(tools.find(t=>t.name==='run_suite')?.inputSchema.properties).toHaveProperty('suiteName');
      expect(tools.find(t=>t.name==='run_suite')?.inputSchema.properties).toHaveProperty('suite');
      const cliList=await run(['suite:list']); expect(cliList.code,cliList.stdout+cliList.stderr).toBe(0);
      const listed=await client.callTool({name:'list_suites',arguments:{}});
      expect(listed.isError).not.toBe(true);
      const list=JSON.parse((listed.content as Array<{text:string}>)[0]!.text);
      expect(list.total).toBe(5);
      expect(Object.fromEntries(list.suites.map((s:{name:string;flowCount:number})=>[s.name,s.flowCount]))).toEqual({empty:0,pass:1,mixed:2,noop:1,selector:1});
      for (const suite of list.suites) {
        const line=cliList.stdout.split('\n').find(l=>l.includes(suite.id.slice(0,8)));
        expect(line).toContain(suite.name);
        expect(line?.trim().endsWith(String(suite.flowCount))).toBe(true);
      }
      expect(list.suites.find((s:{name:string})=>s.name==='mixed').flows.map((f:{flowName:string;orderIndex:number})=>[f.flowName,f.orderIndex])).toEqual([['Healthy',0],['Wrong status <&>',1]]);
      for (const suite of ['pass',list.suites.find((s:{name:string})=>s.name==='pass').id]) {
        const result=await client.callTool({name:'run_suite',arguments:{suite}});
        expect(result.isError).not.toBe(true);
        expect(JSON.parse((result.content as Array<{text:string}>)[0]!.text)).toMatchObject({suite:'pass',success:true,ci:true});
      }
      for (const args of [{},{suite:''},{suite:42},{suite:'--parallel'},{suite:'pass',suiteName:'mixed'},{suite:'pass',profile:''}]) {
        const rejected=await client.callTool({name:'run_suite',arguments:args});
        expect(rejected.isError).toBe(true);
        expect((rejected.content as Array<{text:string}>)[0]!.text).toMatch(/suiteName|suite|profile/i);
      }
    } finally {await client.close()}
  },60_000);

  it('returns config exit 2 and pure JSON for malformed commands; report hints stay on stderr',async()=>{
    for(const args of [['not-a-real-command'],['run'],['run','--ci'],['run','Healthy','--profile'],['run','Healthy','--profile','missing-profile'],['run','unknown-flow']]) {
      const result=await run([...args,'--output','json'],{NO_COLOR:'1'});
      expect(result.code,args.join(' ')+result.stderr).toBe(2);
      expect(JSON.parse(result.stdout).passed).toBe(false);
    }
    for(const entry of [{name:'Healthy',code:0,passed:true},{name:'Wrong status <&>',code:1,passed:false}]) {
      const result=await run(['run',entry.name,'--ci','--no-ai','--output','json','--reporter','junit'],{NO_COLOR:'1'});
      expect(result.code,result.stdout+result.stderr).toBe(entry.code);
      const json=JSON.parse(result.stdout); expect(json.passed).toBe(entry.passed);
      expect(json.steps).toHaveLength(2);
      expect(result.stderr).toContain('JUnit report:');
      expect(readFileSync(json.junitPath,'utf8')).toContain(entry.passed?'failures="0"':'failures="1"');
    }
  },60_000);

  it('doctor fails required checks but optional services do not fail a healthy project',async()=>{
    const result=await run(['doctor'],{PLAYWRIGHT_BROWSERS_PATH:join(workspace,'nonexistent-browser-cache'),ANTHROPIC_API_KEY:'',NO_COLOR:'1'});
    expect(result.code,result.stdout+result.stderr).toBe(1);
    expect(result.stdout).toMatch(/FAIL.*Playwright Chromium browser/);
    // Full Chromium binary is installed by CI; local headless-only runs can
    // validate the failed required check without claiming this positive gate.
    const regular=await run(['doctor'],{NO_COLOR:'1'});
    if(regular.stdout.includes('binary not found') && process.env.CI !== 'true') return;
    expect(regular.code,regular.stdout+regular.stderr).toBe(0);
  },60_000);

  it('fails missing and empty suites and writes explicit failed JUnit instead of a stale pass', async () => {
    const file = join(workspace, 'suite.xml');
    for (const name of ['missing', 'empty']) {
      // A previously passing report must not survive as a false signal.
      writeFileSync(file, '<testsuite tests="1" failures="0"/>');
      const result = await run(['suite:run', name, '--ci', '--reporter', 'junit', '--output', file]);
      expect(result.code, result.stdout + result.stderr).toBe(1);
      expect(result.stdout).toMatch(/Suite not found|No flows in this suite/);
      expect(readFileSync(file, 'utf8')).toContain('failures="1"');
    }
    const empty = await run(['suite:run', 'empty', '--ci', '--output', 'json']);
    expect(empty.code).toBe(1);
    expect(JSON.parse(empty.stdout)).toMatchObject({ success: false, total: 0, results: [], error: 'No flows in this suite.' });
  });

  it('returns a passing suite as JSON, with a new JUnit and a CI-marked flow manifest', async () => {
    const result = await run(['suite:run', 'pass', '--ci', '--output', 'json', '--reporter', 'junit']);
    expect(result.code, result.stdout + result.stderr).toBe(0);
    const json = JSON.parse(result.stdout);
    expect(json).toMatchObject({ success: true, total: 1, passed: 1, failed: 0, ci: true });
    expect(evidence(json.results[0])).toMatchObject({ ci: true, status: 'passed' });
    expect(readFileSync(json.junitPath, 'utf8')).toContain('failures="0"');
  });

  it.each([false, true])('reports a mixed suite accurately with parallel=%s and no model traffic', async (parallel) => {
    const before = aiRequests;
    const result = await run(['suite:run', 'mixed', '--ci', '--output', 'json', '--reporter', 'junit', ...(parallel ? ['--parallel'] : [])]);
    expect(result.code, result.stdout + result.stderr).toBe(1);
    const json = JSON.parse(result.stdout);
    expect(json).toMatchObject({ success: false, total: 2, passed: 1, failed: 1, ci: true, parallel });
    expect(json.results.map((r: { passed: boolean }) => r.passed)).toEqual([true, false]);
    expect(evidence(json.results[0])).toMatchObject({ ci: true, status: 'passed' });
    expect(evidence(json.results[1])).toMatchObject({ ci: true, status: 'failed' });
    const xml = readFileSync(json.junitPath, 'utf8');
    expect(xml).toContain('tests="2" failures="1"');
    expect(xml).toContain('Wrong status &lt;&amp;&gt;');
    expect(xml).toContain('Expected status 201, got 200');
    expect(aiRequests).toBe(before);
  });

  it('fails a suite containing a no-action flow instead of returning an empty successful run', async () => {
    const result = await run(['suite:run', 'noop', '--ci', '--output', 'json', '--reporter', 'junit']);
    expect(result.code).toBe(1);
    const json = JSON.parse(result.stdout);
    expect(json).toMatchObject({ success: false, total: 1, passed: 0, failed: 1 });
    expect(json.results[0]).toMatchObject({ passed: false, runId: null, error: 'Flow has no executable actions' });
    expect(readFileSync(json.junitPath, 'utf8')).toContain('failures="1"');
  });

  it('rejects an unknown explicit profile instead of running against a fallback', async () => {
    const result = await run(['suite:run', 'pass', '--profile', 'missing-profile', '--ci', '--output', 'json']);
    expect(result.code).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({ success: false, total: 0, error: 'Profile not found: missing-profile' });
  });

  it('honors --no-ai even when the default CI policy allows summaries', async () => {
    config('summary-only');
    try {
      const before = aiRequests;
      const result = await run(['suite:run', 'mixed', '--ci', '--no-ai', '--output', 'json']);
      expect(result.code).toBe(1);
      expect(JSON.parse(result.stdout)).toMatchObject({ success: false, failed: 1 });
      expect(aiRequests).toBe(before);
    } finally { config(); }
  });

  it('refuses to auto-apply a selector repair in CI and avoids the model endpoint', async () => {
    const before = aiRequests;
    const result = await run(['suite:run', 'selector', '--ci', '--no-ai', '--output', 'json']);
    expect(result.code, result.stdout + result.stderr).toBe(1);
    const json = JSON.parse(result.stdout);
    expect(json.results[0].error).toMatch(/Timeout|waiting for|locator/i);
    expect(evidence(json.results[0])).toMatchObject({ ci: true, status: 'failed' });
    const db = new DatabaseManager({ dbPath, screenshotsPath: join(project, 'screenshots'), sessionsPath: join(project, 'sessions') });
    try { expect(db.getFlow(selectorFlowId)!.graph).toBe(originalGraph); } finally { db.close(); }
    expect(aiRequests).toBe(before);
  }, 60_000);

  it('exposes real passing and failing suite results through MCP', async () => {
    const before = aiRequests;
    config('summary-only');
    const transport = new StdioClientTransport({ command: process.execPath, args: [join(root, 'mcp-server.js')], cwd: workspace, env: env() });
    const client = new Client({ name: 'suite-test', version: '1.0.0' }, { capabilities: {} });
    try {
      await client.connect(transport);
      for (const suiteName of ['pass', 'mixed', 'empty']) {
        const result = await client.callTool({ name: 'run_suite', arguments: { suiteName } });
        expect(result.isError).not.toBe(true);
        const content = result.content as Array<{ type: string; text: string }>;
        const json = JSON.parse(content[0].text);
        expect(json).toMatchObject({ suite: suiteName, success: suiteName === 'pass', ci: true });
      }
      expect(aiRequests).toBe(before);
    } finally { await client.close(); config(); }
  });
});

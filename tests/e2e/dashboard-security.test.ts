import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, request } from 'node:http';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';

const cli = resolve('ghostrun.js');
const project = mkdtempSync(join(tmpdir(), 'ghostrun-dashboard-proof-'));
const home = join(project, 'home');
mkdirSync(home, { mode: 0o700 });
mkdirSync(join(project, '.ghostrun'), { mode: 0o700 });
writeFileSync(join(project, '.ghostrun', 'config.json'), JSON.stringify({
  version: '1.0', interactionMode: 'auto',
  policies: { allowAiInCi: 'off', allowPageScripts: false, allowAutoRepairApply: false },
}));
const env = {
  PATH: process.env.PATH || '', HOME: home, USERPROFILE: home,
  XDG_CACHE_HOME: home, NO_COLOR: '1', GHOSTRUN_QUIET: '1', CI: 'true',
};
const flowName = "QA <img src=x onerror=\"window.__dashboardInjected=1\"> ' \" & <script>window.__dashboardInjected=2</script>";
let fixtureHits = 0;
const fixture = createServer((req, res) => {
  fixtureHits += 1;
  res.writeHead(req.url === '/health' ? 200 : 404, { 'Content-Type': 'application/json' });
  res.end('{"ok":true}');
});
let port: number;
let child: ChildProcess;
let token: string;
let flowId: string;

type Reply = { status: number; headers: import('http').IncomingHttpHeaders; body: string };
function call(method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Reply> {
  return new Promise((ok, fail) => {
    const req = request({ hostname: '127.0.0.1', port, method, path,
      headers: { ...(body === undefined ? {} : {
        'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)),
      }), ...headers },
    }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('end', () => ok({ status: res.statusCode || 0, headers: res.headers, body: text }));
    });
    req.setTimeout(25_000, () => req.destroy(new Error('Dashboard request timeout')));
    req.on('error', fail);
    req.end(body);
  });
}
function cliRun(args: string[]) {
  const out = spawnSync(process.execPath, [cli, ...args], { cwd: project, env, encoding: 'utf8', timeout: 20_000 });
  expect(out.status, out.stdout + out.stderr).toBe(0);
}
function listen(server: ReturnType<typeof createServer>) {
  return new Promise<number>((ok, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => ok((server.address() as { port: number }).port));
  });
}
function stop(server: ReturnType<typeof createServer>) {
  return new Promise<void>(ok => server.close(() => ok()));
}
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

beforeAll(async () => {
  const fixturePort = await listen(fixture);
  const probe = createServer();
  port = await listen(probe);
  await stop(probe);
  const flow = {
    version: '1.0.0',
    flow: { name: flowName, graph: { nodes: [
      { id: 'get', type: 'action', action: 'http:request', method: 'GET', url: `http://127.0.0.1:${fixturePort}/health` },
      { id: 'status', type: 'action', action: 'assert:response', assert: 'status', expected: 200 },
      { id: 'json', type: 'action', action: 'assert:response', assert: 'json:path', path: '$.ok', expected: true },
    ], edges: [{ source: 'get', target: 'status' }, { source: 'status', target: 'json' }] } },
  };
  const flowPath = join(project, 'fixture.flow.json');
  writeFileSync(flowPath, JSON.stringify(flow));
  cliRun(['flow:import', flowPath]);
  child = spawn(process.execPath, [cli, 'serve', '--ui', '--port', String(port)], {
    cwd: project, env, stdio: 'ignore',
  });
  const deadline = Date.now() + 15_000;
  let reply: Reply | undefined;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('Dashboard exited before readiness');
    try { reply = await call('GET', '/'); break; } catch { await pause(100); }
  }
  expect(reply?.status).toBe(200);
  token = reply?.body.match(/const DASHBOARD_TOKEN = '([a-f0-9]{64})'/)?.[1] || '';
  expect(token).toMatch(/^[a-f0-9]{64}$/);
  const flows = JSON.parse((await call('GET', '/api/flows')).body);
  const matched = flows.flows.find((f: { name: string }) => f.name === flowName);
  expect(matched).toBeDefined();
  flowId = matched.id;
}, 30_000);

afterAll(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGINT'); // Only the child process started by this isolated test.
    const closed = new Promise<void>(ok => child.once('exit', () => ok()));
    await Promise.race([closed, pause(3000)]);
    if (child.exitCode === null) child.kill('SIGTERM');
  }
  if (fixture.listening) await stop(fixture);
  // Retain the synthetic disposable workspace/evidence for inspection.
});

describe('local dashboard actual CLI boundary', () => {
  it('listens only on IPv4 loopback and returns nonce-protected pages', async () => {
    if (process.platform === 'linux') {
      const rows = readFileSync('/proc/net/tcp', 'utf8').split('\n').slice(1).map(line => line.trim().split(/\s+/));
      const listeners = rows.filter(row => row[3] === '0A' && row[1]?.endsWith(':' + port.toString(16).toUpperCase().padStart(4, '0')));
      expect(listeners.some(row => row[1]?.startsWith('0100007F:'))).toBe(true);
      expect(listeners.some(row => row[1]?.startsWith('00000000:'))).toBe(false);
    }
    const a = await call('GET', '/');
    const b = await call('GET', '/');
    const nonce = a.body.match(/<script nonce="([^"]+)">/)?.[1];
    expect(nonce).toBeTruthy();
    expect(b.body.match(/<script nonce="([^"]+)">/)?.[1]).not.toBe(nonce);
    expect(a.headers['content-security-policy']).toContain(`script-src 'nonce-${nonce}'`);
    expect(a.headers['content-security-policy']).not.toContain("script-src 'unsafe-inline'");
    expect(a.headers['cache-control']).toBe('no-store');
    expect(a.headers['access-control-allow-origin']).toBeUndefined();
    expect(a.body).not.toMatch(/onclick\s*=/i);
  });

  it('refuses unexpected Host, Origin and browser cross-origin requests without CORS', async () => {
    for (const headers of [
      { Host: `bad.example:${port}` },
      { Origin: 'https://bad.example' },
      { Origin: 'null' },
      { Origin: `http://localhost:${port}` },
      { 'Sec-Fetch-Site': 'cross-site' },
    ]) {
      const result = await call('GET', '/api/flows', headers as Record<string, string>);
      expect(result.status).toBe(403);
      expect(result.headers['access-control-allow-origin']).toBeUndefined();
    }
    const options = await call('OPTIONS', '/api/commands/run', { Origin: 'https://bad.example' });
    expect(options.status).toBe(403);
    expect(options.headers['access-control-allow-origin']).toBeUndefined();
    expect((await call('GET', '/api/flows', { Host: `localhost:${port}`, Origin: `http://localhost:${port}` })).status).toBe(200);
  });

  it('refuses all tokenless and cross-origin mutations, including deletion and legacy GET runs', async () => {
    const body = JSON.stringify({ command: 'status', args: [] });
    const headers = { 'x-ghostrun-dashboard': token };
    const before = fixtureHits;
    const denied = [
      await call('POST', '/api/commands/run', {}, body),
      await call('POST', '/api/commands/run?token=' + token, {}, body),
      await call('POST', '/api/commands/run', { 'x-ghostrun-dashboard': 'f'.repeat(64) }, body),
      await call('POST', '/api/commands/run', { ...headers, Origin: 'https://bad.example' }, body),
      await call('POST', '/api/chat', {}, JSON.stringify({ message: 'run ' + flowId })),
      await call('DELETE', '/api/flows/' + flowId),
      await call('DELETE', '/api/flows/' + flowId, { ...headers, Origin: 'https://bad.example' }),
      await call('POST', '/api/run?id=' + flowId),
    ];
    expect(denied.map(r => r.status)).toEqual(Array(denied.length).fill(403));
    expect((await call('GET', '/api/run?id=' + flowId + '&token=' + token)).status).toBe(405);
    expect(fixtureHits).toBe(before);
    expect(JSON.parse((await call('GET', '/api/flows')).body).flows.some((f: {id: string}) => f.id === flowId)).toBe(true);
    expect(JSON.parse((await call('GET', '/api/commands')).body).history).toEqual([]);
  });

  it('allows a legitimate token-gated status command and one streamed local flow, rejecting malformed bodies', async () => {
    const headers = { 'x-ghostrun-dashboard': token, Origin: `http://127.0.0.1:${port}` };
    const command = await call('POST', '/api/commands/run', headers, JSON.stringify({ command: 'status', args: [] }));
    expect(command.status).toBe(200);
    expect(JSON.parse(command.body).status).toBe('passed');
    expect((await call('POST', '/api/commands/run', headers, '[]')).status).toBe(400);
    expect((await call('POST', '/api/commands/run', headers, JSON.stringify({ command: 'monitor', args: ['schedule','remove','fixture'] }))).status).toBe(400);
    expect((await call('POST', '/api/chat', headers, JSON.stringify({ message: 'x'.repeat(4_001) }))).status).toBe(400);
    expect((await call('POST', '/api/commands/run', headers, JSON.stringify({ command: 'status', args: ['x'.repeat(65_000)] }))).status).toBe(400);
    const before = fixtureHits;
    const run = await call('POST', '/api/run?id=' + encodeURIComponent(flowId), headers);
    expect(run.status).toBe(200);
    expect(run.headers['content-type']).toBe('text/event-stream');
    expect(run.body).toMatch(/event: done\ndata: \{"passed":true/);
    expect(fixtureHits).toBe(before + 1);
    expect(JSON.parse((await call('GET', '/api/runs')).body).some((r: {status: string}) => r.status === 'passed')).toBe(true);
  }, 30_000);

  // Optional exact sandbox-enabled local browser proof; no browser download here.
  // The HTTP/policy tests above run on every CI platform regardless.
  it.skipIf(!process.env.GHOSTRUN_DASHBOARD_TEST_CHROME)('renders hostile-looking flow names as literal text and runs through the nonce-authorized dashboard UI', async () => {
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({
      executablePath: process.env.GHOSTRUN_DASHBOARD_TEST_CHROME,
      headless: true, chromiumSandbox: true,
    });
    try {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${port}`);
      await page.locator('.flow-name').filter({ hasText: flowName }).waitFor();
      expect(await page.locator('.flow-name').first().textContent()).toBe(flowName);
      expect(await page.locator('.flow-name img, .flow-name script').count()).toBe(0);
      expect(await page.evaluate(() => (window as any).__dashboardInjected)).toBeUndefined();
      const before = fixtureHits;
      await page.locator('[data-run-flow]').first().click();
      await page.locator('#log-status').filter({ hasText: '✓ Passed' }).waitFor();
      expect(fixtureHits).toBe(before + 1);
    } finally { await browser.close(); }
  }, 30_000);
});

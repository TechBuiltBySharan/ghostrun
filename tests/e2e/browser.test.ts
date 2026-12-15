/** Browser and API E2E tests against an isolated loopback HTTP fixture. */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const PROJECT_ROOT = path.resolve(__dirname, '../..');
const GHOSTRUN_CLI = path.join(PROJECT_ROOT, 'ghostrun.js');

/** Isolated project workspace — same DB path for DatabaseManager and ghostrun CLI. */
const E2E_WORKSPACE = path.join(os.tmpdir(), `ghostrun-e2e-${process.pid}`);
const E2E_GHOSTRUN = path.join(E2E_WORKSPACE, '.ghostrun');
const E2E_DB = path.join(E2E_GHOSTRUN, 'data', 'ghostrun.db');

function ensureE2eWorkspace(): void {
  fs.mkdirSync(path.join(E2E_GHOSTRUN, 'data'), { recursive: true });
  fs.mkdirSync(path.join(E2E_GHOSTRUN, 'screenshots'), { recursive: true });
  fs.mkdirSync(path.join(E2E_GHOSTRUN, 'sessions'), { recursive: true });
  const configPath = path.join(E2E_GHOSTRUN, 'config.json');
  if (!fs.existsSync(configPath)) {
    fs.writeFileSync(configPath, JSON.stringify({ version: '1.0' }, null, 2));
  }
}

type TestDatabaseManager = InstanceType<typeof import('../../packages/database/src/manager').DatabaseManager>;

async function createTestDatabase(): Promise<TestDatabaseManager> {
  ensureE2eWorkspace();
  const { DatabaseManager } = await import('../../packages/database/src/manager');
  return new DatabaseManager({
    dbPath: E2E_DB,
    screenshotsPath: path.join(E2E_GHOSTRUN, 'screenshots'),
    sessionsPath: path.join(E2E_GHOSTRUN, 'sessions'),
  });
}

/** Run `node ghostrun.js <args>` synchronously and return stdout + exit code. */
function ghostrun(args: string, env?: Record<string, string>): { stdout: string; stderr: string; status: number } {
  ensureE2eWorkspace();
  const result = spawnSync(
    process.execPath,
    [GHOSTRUN_CLI, ...args.split(/\s+/).filter(Boolean)],
    {
      cwd: E2E_WORKSPACE,
      env: { ...process.env, ...env },
      encoding: 'utf8',
      timeout: 60_000,
    }
  );
  return {
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    status: result.status ?? 1,
  };
}

// Run the server in a separate process: the CLI tests use spawnSync, so
// serving requests from the Vitest event loop would deadlock while the CLI runs.
const FIXTURE_SERVER = `
  const { createServer } = require('node:http');
  const server = createServer((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { location: '/' }).end();
    } else if (req.url === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' }).end('User-agent: *\\nDisallow: /private\\n');
    } else if (req.url === '/posts/1') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 1, title: 'Fixture post' }));
    } else if (req.url === '/') {
      res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><html lang="en"><title>GhostRun E2E Fixture</title><body><main><h1>Fixture home</h1></main></body></html>');
    } else {
      res.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1', () => console.log(server.address().port));
`;

let fixture: ChildProcess | undefined;
let fixtureOrigin: string;

beforeAll(async () => {
  const child = spawn(process.execPath, ['-e', FIXTURE_SERVER], { stdio: ['ignore', 'pipe', 'inherit'] });
  fixture = child;
  const port = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('Fixture did not start listening'));
    }, 5000);
    child.once('error', (err) => { clearTimeout(timer); reject(err); });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error('Fixture exited: ' + code)); });
    let stdout = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
      if (!stdout.includes('\n')) return;
      clearTimeout(timer);
      const value = stdout.split('\n')[0].trim();
      if (!/^\d+$/.test(value)) reject(new Error('Fixture did not return a port'));
      else resolve(value);
    });
  });
  fixtureOrigin = 'http://127.0.0.1:' + port;
});

afterAll(async () => {
  const child = fixture;
  if (child && child.exitCode === null && child.signalCode === null && child.pid) {
    await new Promise<void>((resolve) => {
      child.once('exit', () => resolve());
      if (!child.kill()) resolve();
    });
  }
  fs.rmSync(E2E_WORKSPACE, { recursive: true, force: true });
});

describe('Loopback HTTP fixture', () => {
  it('serves HTML and follows a same-origin redirect', async () => {
    const res = await fetch(fixtureOrigin + '/redirect');
    expect(res.status).toBe(200);
    expect(res.redirected).toBe(true);
    expect(await res.text()).toContain('<h1>Fixture home</h1>');
  });

  it('serves crawler instructions with the expected policy', async () => {
    const res = await fetch(fixtureOrigin + '/robots.txt');
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Disallow: /private');
  });
});

describe('Programmatic flow: API-only http:request + assert:response', () => {
  let flowId: string;
  let db: TestDatabaseManager;

  beforeAll(async () => {
    db = await createTestDatabase();

    // API-only flow: HTTP GET + assert status 200. No browser required.
    const graph = {
      nodes: [
        {
          id: 'n1',
          type: 'action',
          label: 'GET /posts/1',
          action: 'http:request',
          method: 'GET',
          url: fixtureOrigin + '/posts/1',
        },
        {
          id: 'n2',
          type: 'action',
          label: 'Assert status 200',
          action: 'assert:response',
          assertType: 'status',
          expected: 200,
        },
      ],
      edges: [{ source: 'n1', target: 'n2' }],
    };

    const flow = db.createFlow({
      name:        'E2E Test — API http:request + assert:response',
      description: 'Programmatically created API flow for e2e test',
      graph,
    });

    flowId = flow.id;
  });

  afterAll(() => {
    try {
      if (flowId) db?.deleteFlow(flowId);
      db?.close();
    } catch { /* best-effort cleanup */ }
  });

  it('flow is stored in the database', () => {
    const retrieved = db.getFlow(flowId);
    expect(retrieved).not.toBeNull();
    expect(retrieved!.name).toContain('http:request');
    const graph = JSON.parse(retrieved!.graph);
    expect(graph.nodes).toHaveLength(2);
    expect(graph.nodes[0].action).toBe('http:request');
    expect(graph.nodes[1].action).toBe('assert:response');
  });

  it(
    'ghostrun run executes the API flow and produces a run record',
    async () => {
      // Run via CLI subprocess — tests the full stack without a browser.
      const result = ghostrun(`run ${flowId} --ci --reporter junit --output test-results/api-pass.xml`);

      expect(result.status, result.stdout + result.stderr).toBe(0);
      const runs = db.listRuns(flowId, 5);
      expect(runs[0]?.status).toBe('passed');
      // The output should mention the flow name
      expect(result.stdout + result.stderr).toMatch(/E2E Test|http:request|posts/i);
      const xml = fs.readFileSync(path.join(E2E_WORKSPACE, 'test-results/api-pass.xml'), 'utf8');
      expect(xml).toContain('failures="0"');
      expect(xml).toContain('Assert status 200');
    },
    60_000
  );

  it('writes JUnit for a failed flow before returning a non-zero exit code', () => {
    const failureFlow = db.createFlow({
      name: 'E2E Test — wrong status <&>',
      graph: {
        nodes: [
          { id: 'get', type: 'action', label: 'Read order', action: 'http:request', method: 'GET', url: fixtureOrigin + '/posts/1' },
          { id: 'status', type: 'action', label: 'Expect 201', action: 'assert:response', assertType: 'status', expected: 201 },
        ],
        edges: [{ source: 'get', target: 'status' }],
      },
    });
    const result = ghostrun(`run ${failureFlow.id} --ci --reporter junit --output test-results/api-fail.xml`);
    expect(result.status, result.stdout + result.stderr).toBe(1);
    const xml = fs.readFileSync(path.join(E2E_WORKSPACE, 'test-results/api-fail.xml'), 'utf8');
    expect(xml).toContain('failures="1"');
    expect(xml).toContain('<failure ');
    expect(xml).toContain('Expected status 201, got 200');
    expect(xml).toContain('&lt;&amp;&gt;');
  }, 60_000);

  it('keeps the default report path when no output file is requested', () => {
    const reportsDir = path.join(E2E_GHOSTRUN, 'reports');
    const before = new Set(fs.existsSync(reportsDir) ? fs.readdirSync(reportsDir) : []);
    const result = ghostrun(`run ${flowId} --ci --reporter junit`);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    // Run timestamps can tie in SQLite; compare files rather than guessing the newest run.
    const created = fs.readdirSync(reportsDir)
      .filter(name => !before.has(name) && /^junit-.*\.xml$/.test(name));
    expect(created).toHaveLength(1);
    const xml = fs.readFileSync(path.join(reportsDir, created[0]), 'utf8');
    expect(xml).toContain('failures="0"');
    expect(xml).toContain('Assert status 200');
  }, 60_000);
});

// ---------------------------------------------------------------------------
// 4. --ci flag behaviour
//
//    In CI mode the executor must NOT auto-apply selector repairs to the flow
//    graph. We verify this by inspecting autoApplySelectorRepairProposal
//    through a failing run: with --ci, the flow graph must be unchanged after
//    failure (no silent mutation).
// ---------------------------------------------------------------------------

describe('--ci flag behaviour', () => {
  let flowId: string;
  let db: TestDatabaseManager;

  // A flow that will always fail: click a selector that does not exist
  const BROKEN_SELECTOR = '#ghostrun-nonexistent-element-xyzzy';

  beforeAll(async () => {
    db = await createTestDatabase();

    const graph = {
      nodes: [
        {
          id: 'n1',
          type: 'action',
          label: 'Navigate to the local fixture',
          position: { x: 0, y: 0 },
          data: { action: 'navigate', url: fixtureOrigin },
          action: 'navigate',
          url:    fixtureOrigin,
        },
        {
          id: 'n2',
          type: 'action',
          label: 'Click broken element',
          position: { x: 0, y: 100 },
          data: { action: 'click', selector: BROKEN_SELECTOR },
          action:   'click',
          selector: BROKEN_SELECTOR,
        },
      ],
      edges: [{ from: 'n1', to: 'n2' }],
      appUrl: fixtureOrigin,
    };

    const flow = db.createFlow({
      name:  'CI Test — broken selector flow',
      graph,
    });
    flowId = flow.id;
  });

  afterAll(() => {
    try {
      if (flowId) db?.deleteFlow(flowId);
      db?.close();
    } catch { /* best-effort cleanup */ }
  });

  it(
    'run exits non-zero when a selector is missing (with --ci)',
    () => {
      const result = ghostrun(`run ${flowId} --ci`);
      // Must fail (non-zero exit)
      expect(result.status).not.toBe(0);
    },
    60_000
  );

  it(
    'run with --ci does not mutate the flow graph on failure (no auto-heal)',
    async () => {
      // Capture graph snapshot before
      const graphBefore = db.getFlow(flowId)!.graph;

      ghostrun(`run ${flowId} --ci`);

      // Graph must be identical after the failing run
      const graphAfter = db.getFlow(flowId)!.graph;
      expect(graphAfter).toBe(graphBefore);
    },
    60_000
  );

  it(
    'run without --ci also does not mutate the graph when allowAutoRepairApply is not set',
    async () => {
      // Default config has allowAutoRepairApply = false, so no mutation either way
      const graphBefore = db.getFlow(flowId)!.graph;

      ghostrun(`run ${flowId}`);

      const graphAfter = db.getFlow(flowId)!.graph;
      expect(graphAfter).toBe(graphBefore);
    },
    60_000
  );

  it(
    'stdout includes [ci] annotation when --ci flag is passed',
    () => {
      const result = ghostrun(`run ${flowId} --ci`);
      // The CLI prints "[ci]" in the run header
      expect(result.stdout + result.stderr).toMatch(/\[ci\]/i);
    },
    60_000
  );
});

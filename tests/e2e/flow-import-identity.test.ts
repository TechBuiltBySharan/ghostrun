import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const workspace = mkdtempSync(join(tmpdir(), 'ghostrun-import-identity-'));
const home = join(workspace, 'home');
const project = join(workspace, '.ghostrun');
mkdirSync(home, { mode: 0o700 });
mkdirSync(project, { mode: 0o700 });
writeFileSync(join(project, 'config.json'), JSON.stringify({ version: '1.0', policies: { allowAiInCi: 'off' } }));
const cli = resolve('ghostrun.js');
const env = {
  PATH: process.env.PATH || '', HOME: home, USERPROFILE: home, NO_COLOR: '1',
  GHOSTRUN_QUIET: '1', CI: 'true',
  ...Object.fromEntries(['SystemRoot', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT'].flatMap(key => process.env[key] ? [[key, process.env[key]!]] : [])),
};
const requests: string[] = [];
const server = createServer((req, res) => {
  requests.push(req.url || '');
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ ok: true }));
});
let origin = '';

function run(args: string[], expected = 0) {
  return new Promise<string>((resolveRun, reject) => {
    execFile(process.execPath, [cli, ...args], { cwd: workspace, env, timeout: 45_000 }, (err, stdout, stderr) => {
      try { expect(err ? err.code : 0, stdout + stderr).toBe(expected); resolveRun(stdout + stderr); }
      catch (error) { reject(error); }
    });
  });
}
function snapshot() {
  const db = new Database(join(project, 'data', 'ghostrun.db'), { readonly: true, fileMustExist: true });
  try {
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(db.pragma('foreign_key_check')).toEqual([]);
    return {
      flows: db.prepare('SELECT * FROM flows ORDER BY id').all() as Array<{ id: string; name: string; graph: string; description: string | null; verified: number }>,
      runs: db.prepare('SELECT * FROM runs ORDER BY id').all() as Array<{ id: string; flow_id: string }>,
      suiteFlows: db.prepare('SELECT * FROM suite_flows ORDER BY id').all(),
      history: db.prepare('SELECT * FROM flow_import_history ORDER BY replaced_at, id').all() as Array<{ flow_id: string; snapshot: string }>,
      schemaVersion: db.pragma('user_version', { simple: true }),
    };
  } finally { db.close(); }
}
function files() {
  return ['browser', 'api', 'generated'].flatMap(kind => {
    const dir = join(project, 'flows', kind);
    return readdirSync(dir).filter(file => file.endsWith('.flow.json')).sort().map(file => ({
      path: join(dir, file), contents: readFileSync(join(dir, file), 'utf8'),
    }));
  });
}
function fixture(file: string, name: string, url: string, description?: string) {
  const nodes = [
    { id: 'get', type: 'action', action: 'http:request', method: 'GET', url: origin + url },
    { id: 'status', type: 'action', action: 'assert:response', assert: 'status', expected: 200 },
  ];
  const graph = { nodes, edges: [{ source: 'get', target: 'status' }] };
  const path = join(workspace, file);
  writeFileSync(path, JSON.stringify({ version: '1.0.0', flow: { name, description, graph } }), { flag: 'wx' });
  return { path, graph };
}
const noAi = ['--ci', '--no-ai', '--output', 'json'];
beforeAll(async () => {
  await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing loopback endpoint');
  origin = 'http://127.0.0.1:' + address.port;
});
afterAll(async () => {
  await new Promise<void>(resolveClose => server.close(() => resolveClose()));
  // Retain the independent synthetic test workspace; no user data is removed.
});

describe('actual CLI import identity', () => {
  it('updates exact names in place, preserves old runs/files/content history, and requires IDs for copies', async () => {
    const original = fixture('original.json', 'QA import', '/old', 'old notes');
    const revised = fixture('revised.json', 'QA import', '/new');
    const copied = fixture('copy.json', 'QA import', '/copy');
    const related = fixture('related.json', 'QA import secondary', '/related');

    expect(await run(['flow:import', original.path])).toContain('Imported');
    const initial = snapshot();
    expect(initial.schemaVersion).toBe(10);
    expect(initial.flows).toHaveLength(1);
    const id = initial.flows[0].id;
    const oldFiles = files();
    expect(oldFiles).toHaveLength(1);
    expect(JSON.parse(oldFiles[0].contents).flow.id).toBe(id);

    await run(['suite:create', 'Import suite']);
    await run(['suite:add', 'Import suite', id]);
    await run(['run', 'QA import', ...noAi]);
    expect(requests).toEqual(['/old']);
    const afterRun = snapshot();
    expect(afterRun.runs).toHaveLength(1);

    expect(await run(['flow:import', revised.path])).toContain('Updated');
    const revisedState = snapshot();
    expect(revisedState.flows).toHaveLength(1);
    expect(revisedState.flows[0].id).toBe(id);
    expect(JSON.parse(revisedState.flows[0].graph)).toEqual(revised.graph);
    expect(revisedState.flows[0].description).toBe('old notes');
    expect(revisedState.runs).toEqual(afterRun.runs);
    expect(revisedState.suiteFlows).toEqual(afterRun.suiteFlows);
    expect(revisedState.history).toHaveLength(1);
    expect(revisedState.history[0].flow_id).toBe(id);
    expect(JSON.parse(JSON.parse(revisedState.history[0].snapshot).graph)).toEqual(original.graph);
    expect(files()).toHaveLength(1);
    expect(files()[0].path).toBe(oldFiles[0].path);
    const revisedFiles = files();

    expect(await run(['flow:import', revised.path])).toContain('Unchanged');
    expect(snapshot()).toEqual(revisedState);
    expect(files()).toEqual(revisedFiles);
    await run(['flow:import', related.path]); // exact match, not substring update
    await run(['run', 'QA import', ...noAi]);
    expect(requests).toEqual(['/old', '/new']);

    expect(await run(['flow:import', copied.path, '--as-new'])).toContain('Imported');
    const copiedState = snapshot();
    expect(copiedState.flows).toHaveLength(3);
    const copy = copiedState.flows.find(f => f.name === 'QA import' && f.id !== id)!;
    expect(copy).toBeDefined();
    expect(JSON.parse(copy.graph)).toEqual(copied.graph);
    expect(files()).toHaveLength(3);
    const beforeAmbiguous = snapshot();
    const beforeFiles = files();
    const error = await run(['run', 'QA import', ...noAi], 2);
    expect(error).toContain('Ambiguous flow');
    expect(error).toContain(id);
    expect(error).toContain(copy.id);
    expect(requests).toEqual(['/old', '/new']);
    const importError = await run(['flow:import', revised.path], 1);
    expect(importError).toContain(id);
    expect(importError).toContain(copy.id);
    expect(snapshot()).toEqual(beforeAmbiguous);
    expect(files()).toEqual(beforeFiles);

    await run(['run', id, ...noAi]);
    await run(['run', copy.id, ...noAi]);
    expect(requests).toEqual(['/old', '/new', '/new', '/copy']);
    expect(snapshot().flows).toHaveLength(3);
    expect(snapshot().history).toHaveLength(1);
    expect(files()).toHaveLength(3);
  }, 90_000);

  it('restores explicit disk IDs and skips ambiguous legacy names without inventing duplicates', async () => {
    const old = snapshot();
    const id = '11111111-2222-4333-8444-555555555555';
    const imported = fixture('restore.json', 'Legacy restore', '/restored');
    const disk = join(project, 'flows', 'browser', 'restored.flow.json');
    writeFileSync(disk, JSON.stringify({ version: '1.1.0', flow: { id, name: 'Legacy restore', graph: imported.graph } }), { flag: 'wx' });
    const ambiguousDisk = join(project, 'flows', 'browser', 'legacy-ambiguous.flow.json');
    writeFileSync(ambiguousDisk, JSON.stringify({ version: '1.0.0', flow: { name: 'QA import', graph: imported.graph } }), { flag: 'wx' });
    const ambiguousBytes = readFileSync(ambiguousDisk, 'utf8');

    await run(['flow:list']);
    await run(['flow:list']);
    const current = snapshot();
    expect(current.flows).toHaveLength(old.flows.length + 1);
    expect(current.flows.find(f => f.id === id)?.name).toBe('Legacy restore');
    expect(files()).toHaveLength(5);
    expect(readFileSync(ambiguousDisk, 'utf8')).toBe(ambiguousBytes);
    await run(['run', id, ...noAi]);
    expect(requests.at(-1)).toBe('/restored');
    expect(snapshot().flows).toHaveLength(old.flows.length + 1);
  }, 45_000);

  it('adopts only an explicit unique legacy import, keeping its path and refusing a name-only copy before adoption', async () => {
    const raw = fixture('legacy-input.json', 'Legacy single', '/legacy');
    const path = join(project, 'flows', 'browser', 'legacy-single.flow.json');
    const bytes = readFileSync(raw.path, 'utf8');
    writeFileSync(path, bytes, { flag: 'wx' });
    await run(['flow:list']);
    const legacy = snapshot().flows.find(f => f.name === 'Legacy single')!;
    expect(legacy).toBeDefined();
    expect(readFileSync(path, 'utf8')).toBe(bytes);
    const countBefore = snapshot().flows.length;
    expect(await run(['flow:import', raw.path, '--as-new'], 1)).toContain('Legacy flow file has no ID');
    expect(snapshot().flows).toHaveLength(countBefore);
    expect(readFileSync(path, 'utf8')).toBe(bytes);
    await run(['flow:import', raw.path]);
    expect(JSON.parse(readFileSync(path, 'utf8')).flow.id).toBe(legacy.id);
    expect(files().filter(f => JSON.parse(f.contents).flow.id === legacy.id)).toHaveLength(1);
    expect(snapshot().flows).toHaveLength(countBefore);
    // Edit only this disposable managed source to represent a user-edited
    // tracked file. Startup sync must retain the old version before import.
    const previous = snapshot();
    const payload = JSON.parse(readFileSync(path, 'utf8'));
    payload.flow.graph.nodes[0].url = origin + '/legacy-revised';
    writeFileSync(path, JSON.stringify(payload));
    await run(['flow:import', path]);
    const after = snapshot();
    expect(after.flows).toHaveLength(countBefore);
    expect(after.history).toHaveLength(previous.history.length + 1);
    expect(after.history.some(h => h.flow_id === legacy.id &&
      JSON.parse(JSON.parse(h.snapshot).graph).nodes[0].url === origin + '/legacy')).toBe(true);
    expect(files().filter(f => JSON.parse(f.contents).flow.id === legacy.id)).toHaveLength(1);
    await run(['run', legacy.id, ...noAi]);
    expect(requests.at(-1)).toBe('/legacy-revised');
  }, 60_000);

  it('MCP get_flow refuses duplicate names and still resolves an explicit full ID', async () => {
    const matches = snapshot().flows.filter(f => f.name === 'QA import');
    expect(matches).toHaveLength(2);
    const client = new Client({ name: 'import-identity-test', version: '1.0.0' }, { capabilities: {} });
    const transport = new StdioClientTransport({ command: process.execPath, args: [resolve('mcp-server.js')], cwd: workspace, env });
    try {
      await client.connect(transport);
      const ambiguous = await client.callTool({ name: 'get_flow', arguments: { flowId: 'QA import' } });
      expect(ambiguous.isError).toBe(true);
      expect(JSON.stringify(ambiguous.content)).toContain(matches[0].id);
      expect(JSON.stringify(ambiguous.content)).toContain(matches[1].id);
      const exact = await client.callTool({ name: 'get_flow', arguments: { flowId: matches[0].id } });
      expect(exact.isError).not.toBe(true);
      expect(JSON.stringify(exact.content)).toContain(matches[0].id);
    } finally { await client.close(); }
  }, 45_000);
});

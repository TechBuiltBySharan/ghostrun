import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const cli = resolve('ghostrun.js');
const workspace = mkdtempSync(join(tmpdir(), 'ghostrun-page-script-proof-'));
const project = join(workspace, 'project');
const home = join(workspace, 'home');
const projectConfig = join(project, '.ghostrun', 'config.json');
const globalConfig = join(home, '.ghostrun', 'config.json');
mkdirSync(join(project, '.ghostrun'), { recursive: true, mode: 0o700 });
mkdirSync(join(home, '.ghostrun'), { recursive: true, mode: 0o700 });
// Preserve CI's actual browser cache when isolating HOME. Do not locate another
// browser, change sandbox flags, or download a substitute.
const browsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH ?? (
  process.platform === 'darwin' ? join(homedir(), 'Library', 'Caches', 'ms-playwright')
    : process.platform === 'win32' ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'ms-playwright')
      : join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'ms-playwright')
);
const hasBrowser = existsSync(chromium.executablePath());
const env = {
  PATH: process.env.PATH || '', HOME: home, USERPROFILE: home, PLAYWRIGHT_BROWSERS_PATH: browsersPath,
  NO_COLOR: '1', GHOSTRUN_QUIET: '1', CI: 'true',
};
let scriptRequests = 0;
const fixture = createServer((req,res) => {
  if (req.url === '/ran') { scriptRequests++; res.end('ok'); return; }
  res.setHeader('Content-Type','text/html');
  res.end('<!doctype html><title>Fixture</title>');
});
function invoke(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((ok, fail) => execFile(
    process.execPath, [cli, ...args], { cwd: project, env, timeout: 60_000 },
    (err, stdout, stderr) => {
      if (err && typeof err.code !== 'number') { fail(err); return; }
      ok({ code: err ? Number(err.code) : 0, stdout, stderr });
    }
  ));
}
function config(path: string, allow?: boolean) {
  writeFileSync(path, JSON.stringify({
    version: '1.0', interactionMode: 'auto',
    policies: { allowAiInCi: 'off', ...(allow === undefined ? {} : { allowPageScripts: allow }) },
  }));
}

describe.skipIf(!hasBrowser)('actual CLI page script opt-in', () => {
  beforeAll(async () => {
    await new Promise<void>(r => fixture.listen(0, '127.0.0.1', r));
    const address = fixture.address() as {port: number};
    const origin = 'http://127.0.0.1:' + address.port;
    config(projectConfig);
    config(globalConfig);
    const path = join(project, 'fixture.json');
    writeFileSync(path, JSON.stringify({ version: '1.0.0', flow: {
      name: 'Page script fixture',
      graph: {
        nodes: [
          { id:'go',type:'action',action:'navigate',url:origin },
          { id:'eval',type:'action',action:'eval',value:"return fetch('/ran').then(() => { document.title='Opted in'; });" },
          { id:'title',type:'action',action:'assert:title',value:'Opted in' },
        ],
        edges: [{ source:'go',target:'eval' }, { source:'eval',target:'title' }],
      },
    }}));
    const imported = await invoke(['flow:import', path]);
    expect(imported.code, imported.stdout + imported.stderr).toBe(0);
  });
  afterAll(async () => {
    if (fixture.listening) await new Promise<void>(r => fixture.close(() => r()));
  });

  it('refuses the script by default and for a global-only opt-in, then permits trusted project opt-in', async () => {
    for (const globalAllow of [undefined,true]) {
      config(projectConfig); config(globalConfig,globalAllow);
      const before=scriptRequests;
      const denied=await invoke(['run','Page script fixture','--ci','--no-ai','--output','json']);
      expect(denied.code).toBe(1);
      const out=JSON.parse(denied.stdout);
      expect(out.passed).toBe(false);
      expect(out.runId).toEqual(expect.any(String));
      expect(out.steps).toHaveLength(2);
      expect(out.steps[0]).toMatchObject({ stepNumber: 1, name: 'navigate', status: 'passed' });
      expect(out.steps[1]).toMatchObject({
        stepNumber: 2, name: 'eval', status: 'failed',
        errorMessage: 'eval action is disabled. Set policies.allowPageScripts=true in .ghostrun/config.json only for trusted flows.',
      });
      expect(scriptRequests).toBe(before);
    }
    config(projectConfig,true);
    const before=scriptRequests;
    const allowed=await invoke(['run','Page script fixture','--ci','--no-ai','--output','json']);
    expect(allowed.code,allowed.stdout+allowed.stderr).toBe(0);
    const out=JSON.parse(allowed.stdout);
    expect(out.passed).toBe(true);
    expect(out.runId).toEqual(expect.any(String));
    expect(out.steps).toHaveLength(3);
    expect(out.steps.map((step: {stepNumber: number; name: string; status: string}) => ({
      stepNumber: step.stepNumber, name: step.name, status: step.status,
    }))).toEqual([
      { stepNumber: 1, name: 'navigate', status: 'passed' },
      { stepNumber: 2, name: 'eval', status: 'passed' },
      { stepNumber: 3, name: 'assert:title', status: 'passed' },
    ]);
    expect(scriptRequests).toBe(before+1);
  }, 60_000);
});

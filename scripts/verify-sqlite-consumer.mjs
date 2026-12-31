// Actual installed GhostRun package, native SQLite and disposable loopback API QA.
// No credential input, browser dependency, external targets or deletion.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, isAbsolute } from 'node:path';

const argv = process.argv.slice(2);
assert.equal(argv.length % 2, 0, 'Expected --key value pairs');
const opts = {};
for (let i = 0; i < argv.length; i += 2) {
  assert(['--cli', '--evidence', '--baseline', '--baseline-node'].includes(argv[i]), 'Unknown argument');
  assert(!opts[argv[i]], 'Duplicate argument');
  opts[argv[i]] = argv[i + 1];
}
function absoluteFile(value) {
  assert(value && isAbsolute(value), 'Explicit absolute trusted CLI path required');
  const path = realpathSync(value);
  assert(statSync(path).isFile(), 'Expected file');
  return path;
}
const cli = absoluteFile(opts['--cli']);
assert(opts['--evidence'] && isAbsolute(opts['--evidence']), 'New absolute evidence directory required');
const evidence = resolve(opts['--evidence']);
mkdirSync(evidence, { mode: 0o700 }); // exclusive: no existing evidence replaced
assert(Boolean(opts['--baseline']) === Boolean(opts['--baseline-node']), 'Baseline CLI and Node must be supplied together');
const baseline = opts['--baseline'] ? { cli: absoluteFile(opts['--baseline']), node: absoluteFile(opts['--baseline-node']) } : null;
const req = createRequire(cli);
const pkg = JSON.parse(readFileSync(join(dirname(cli), 'package.json'), 'utf8'));
assert.equal(pkg.name, 'ghostrun-cli');
assert.equal(pkg.dependencies['better-sqlite3'], '13.2.0');
assert.equal(pkg.engines.node, '>=22.14.0');
assert(Number(process.versions.napi) >= 10, 'Node-API 10 required');
const sqlite = req('better-sqlite3');
const sqlitePkg = req('better-sqlite3/package.json');
assert.equal(sqlitePkg.version, '13.2.0');
const nativeRoot = dirname(req.resolve('better-sqlite3/package.json'));
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const root = mkdtempSync(join(tmpdir(), 'ghostrun-sqlite-consumer-'));
const home = join(root, 'home');
mkdirSync(home, { mode: 0o700 });
const env = { HOME: home, USERPROFILE: home, GHOSTRUN_QUIET: '1', LANG: 'C.UTF-8',
  // Retain OS execution/runtime variables only; no inherited API/provider keys.
  ...Object.fromEntries(['PATH', 'SystemRoot', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'LD_LIBRARY_PATH'].filter(k => process.env[k]).map(k => [k, process.env[k]])),
  TMPDIR: root, TEMP: root, TMP: root, PLAYWRIGHT_BROWSERS_PATH: join(root, 'missing-browser-cache')
};
const events = [];
const server = createServer((request, response) => {
  events.push(request.url);
  if (request.method !== 'GET' || request.url !== '/health') {
    response.writeHead(404); response.end(); return;
  }
  response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify({ ok: true, fixture: 'sqlite-consumer' }));
});
const write = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
const run = (name, cwd, target, args, status = 0) => new Promise((done, reject) => {
  execFile(target.node, [target.cli, ...args], { cwd, env, timeout: 60_000, maxBuffer: 2 * 1024 * 1024 },
    (error, stdout, stderr) => {
      writeFileSync(join(evidence, name + '.stdout.txt'), stdout, { flag: 'wx' });
      writeFileSync(join(evidence, name + '.stderr.txt'), stderr, { flag: 'wx' });
      const code = error ? error.code : 0;
      try { assert.equal(code, status, name + ': ' + stdout + stderr); done(stdout); }
      catch (failure) { reject(failure); }
    });
});
const current = { node: process.execPath, cli };
function workspace(name) {
  const p = join(root, name);
  mkdirSync(join(p, '.ghostrun'), { recursive: true, mode: 0o700 });
  write(join(p, '.ghostrun', 'config.json'), { version: '1.0', policies: { allowAiInCi: 'off' } });
  return p;
}
function dbSnapshot(project) {
  const path = join(project, '.ghostrun', 'data', 'ghostrun.db');
  assert(existsSync(path), 'Project-local SQLite database missing');
  const db = new sqlite(path, { readonly: true, fileMustExist: true });
  try {
    assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
    assert.equal(db.pragma('foreign_key_check').length, 0);
    const tables = {};
    for (const table of ['flows','suites','suite_flows','runs','steps','api_responses']) {
      tables[table] = db.prepare('SELECT * FROM ' + table + ' ORDER BY id').all();
    }
    const schema = db.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' ORDER BY name").all();
    return { userVersion: db.pragma('user_version', { simple: true }), tables, schema };
  } finally { db.close(); }
}
function exportFlow(origin, name, expected) {
  const nodes = [
    { id:'get', type:'action', action:'http:request', method:'GET', url:origin+'/health' },
    { id:'status', type:'action', action:'assert:response', assert:'status', expected },
    { id:'json', type:'action', action:'assert:response', assert:'json:path', path:'$.fixture', expected:'sqlite-consumer' },
  ];
  return { version:'1.0.0', flow:{name, graph:{nodes,edges:[{source:'get',target:'status'},{source:'status',target:'json'}]}} };
}
async function prepare(prefix, project, target, origin, includeNegative) {
  const cases = [['pass','Healthy',200], ...(includeNegative ? [['fail','Wrong status',500]] : [])];
  for (const [suite, name, expected] of cases) {
    const file = join(project, suite+'.flow.json'); write(file, exportFlow(origin,name,expected));
    await run(prefix+'-import-'+suite,project,target,['flow:import',file]);
    await run(prefix+'-create-'+suite,project,target,['suite:create',suite]);
    await run(prefix+'-add-'+suite,project,target,['suite:add',suite,name]);
  }
  if (includeNegative) await run(prefix+'-empty-create',project,target,['suite:create','empty']);
}
async function suite(prefix, project, target, name, success, count) {
  const before = events.length;
  const stdout = await run(prefix,project,target,['suite:run',name,'--ci','--no-ai','--output','json','--reporter','junit'],success?0:1);
  const r = JSON.parse(stdout);
  assert.equal(r.success,success);assert.equal(r.total,count);
  assert.equal(r.passed,success?count:0);
  assert.equal(r.failed,success?0:count);
  assert.equal(events.length-before,count,'exact fixture request count');
  const junit = resolve(project,r.junitPath);
  const text = readFileSync(junit,'utf8');
  assert(text.includes('tests="1" failures="'+(success?'0':'1')+'"'), 'JUnit verdict mismatch');
  const manifests = [];
  for (const item of r.results) {
    assert(item.runId,'Missing persisted run');
    const folder = join(project,'.ghostrun','runs',item.runId);
    const manifest = JSON.parse(readFileSync(join(folder,'manifest.json'),'utf8'));
    assert.equal(manifest.status,success?'passed':'failed');
    const rows = readFileSync(join(folder,'steps.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
    const expected = success?['passed','passed','passed']:['passed','failed','skipped'];
    // Regular CLI's older fail path may omit the unexecuted final node; require
    // the failed status exactly at the assertion and never count a later pass.
    assert.deepEqual(rows.map(x=>x.status), expected.slice(0,rows.length));
    assert(rows.length >= 2 && rows.length <= 3 && (success?rows.length===3:true));
    manifests.push({ runId:item.runId, statuses:rows.map(x=>x.status),
      manifestHash:sha(join(folder,'manifest.json')), stepsHash:sha(join(folder,'steps.jsonl')) });
  }
  return { success, count, junitHash:sha(junit), runIds:manifests };
}
try {
  await new Promise((accept,reject) => { server.once('error',reject);server.listen(0,'127.0.0.1',accept); });
  const origin = 'http://127.0.0.1:'+server.address().port;
  const project = workspace('fresh');
  await prepare('fresh',project,current,origin,true);
  const doctor = await run('fresh-doctor',project,current,['doctor'],1);
  const plainDoctor = doctor.replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(plainDoctor, /\[\s*OK\s*\] Node\.js >= 22\.14\.0 and Node-API >= 10/);

  assert.match(plainDoctor, /\[\s*OK\s*\] Project database/);
  assert.match(plainDoctor, /\[\s*OK\s*\] Project workspace initialised/);
  assert.match(plainDoctor, /\[\s*FAIL\s*\] Playwright Chromium browser/);
  assert.equal((plainDoctor.match(/\[\s*FAIL\s*\]/g) || []).length, 1, plainDoctor);

  const pass = await suite('fresh-pass',project,current,'pass',true,1);
  const fail = await suite('fresh-fail',project,current,'fail',false,1);
  const empty = await suite('fresh-empty',project,current,'empty',false,0);
  // New process must resolve same persisted suite without re-importing it.
  const repeat = await suite('fresh-repeat',project,current,'pass',true,1);
  const freshSnapshot = dbSnapshot(project);
  assert.equal(freshSnapshot.tables.flows.length,2);
  assert.equal(freshSnapshot.tables.suites.length,3);
  assert.equal(freshSnapshot.tables.suite_flows.length,2);
  assert.equal(freshSnapshot.tables.runs.length,3);
  assert.equal(freshSnapshot.userVersion,10);
  for (const result of [pass,fail,repeat]) for (const item of result.runIds) {
    assert(freshSnapshot.tables.runs.some(x=>x.id===item.runId),'Persisted run lost');
    assert(freshSnapshot.tables.steps.some(x=>x.run_id===item.runId),'Persisted steps lost');
  }
  let migration = null;
  if (baseline) {
    // Real v9.6.0 alpha.18 creates and executes the project. Only the new
    // disposable copy is reopened by the candidate: no real customer DB.
    const old = workspace('migration');
    await prepare('old',old,baseline,origin,false);
    const oldRun = await suite('old-pass',old,baseline,'pass',true,1);
    const before = dbSnapshot(old);
    assert.equal(before.userVersion,8);
    const newRun = await suite('new-pass',old,current,'pass',true,1);
    const after = dbSnapshot(old);
    assert.equal(after.userVersion,10);
    assert(after.schema.some(row => row.name === 'flow_import_history'), 'Additive import-history migration missing');
    assert.deepEqual(after.schema.filter(row => !['flow_import_history','suite_flows'].includes(row.name)),before.schema.filter(row => row.name !== 'suite_flows'));
    assert(after.schema.find(row => row.name === 'suite_flows').sql.includes('profile_name TEXT'));
    // Existing startup disk sync updates flow.updated_at even when the graph
    // is unchanged; preserve every substantive field/ID and all other rows.
    const flowContents = rows => rows.map(({ updated_at, ...rest }) => rest);
    assert.deepEqual(flowContents(after.tables.flows),flowContents(before.tables.flows));
    assert.deepEqual(after.tables.suites,before.tables.suites);
    assert.deepEqual(after.tables.suite_flows,before.tables.suite_flows.map(row => ({...row,profile_name:null})));
    for (const t of ['runs','steps','api_responses']) for (const r of before.tables[t]) {
      assert.deepEqual(after.tables[t].find(x=>x.id===r.id),r,'Old record changed: '+t);
    }
    assert.equal(after.tables.runs.length,before.tables.runs.length+1);
    for (const r of oldRun.runIds) {
      const folder=join(old,'.ghostrun','runs',r.runId);
      assert.equal(sha(join(folder,'manifest.json')),r.manifestHash,'Old manifest changed');
      assert.equal(sha(join(folder,'steps.jsonl')),r.stepsHash,'Old step evidence changed');
    }
    migration={preserved:true,userVersion:after.userVersion,beforeRuns:before.tables.runs.length,afterRuns:after.tables.runs.length,
      flowTimestampChangedByExistingDiskSync:after.tables.flows[0].updated_at!==before.tables.flows[0].updated_at,oldRun,newRun};
  }
  const mem = new sqlite(':memory:');
  let sqliteVersion;
  try { sqliteVersion=mem.prepare('SELECT sqlite_version() AS version').get().version; }
  finally { mem.close(); }
  const binaries = Object.keys(req.cache).filter(p=>p.endsWith('.node') && p.startsWith(nativeRoot));
  assert.equal(binaries.length,1,'Expected one actually loaded native SQLite binary');
  const nativePath = binaries[0];
  const summary = {passed:true,node:process.version,abi:process.versions.modules,napi:process.versions.napi,platform:process.platform,arch:process.arch,
    sqliteDependency:sqlitePkg.version,sqliteVersion,nativeBinarySha256:sha(nativePath),nativeBindingPath:nativePath.slice(nativeRoot.length+1),pass,fail,empty,repeat,
    fresh:{userVersion:freshSnapshot.userVersion,flows:2,suites:3,runs:3,integrity:'ok',foreignKeys:'ok'},migration,fixtureRequests:events.length};
  write(join(evidence,'summary.json'),summary);
  console.log(JSON.stringify(summary,null,2)); console.log('Retained disposable workspace:',root);
} finally { await new Promise(resolveServer=>server.close(resolveServer)); }

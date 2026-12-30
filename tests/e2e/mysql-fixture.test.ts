/** Real disposable MySQL fixture service only. Never run against existing application data. */
import { describe, test, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseManager } from '../../packages/database/src/manager';
import { parseMysqlFixtureUrl, parseMysqlFixtureServerKey, runMysqlReadOnlyQuery } from '../../mysql-readonly';

const fixtureUrl = process.env.GHOSTRUN_MYSQL_TEST_URL;
const suite = fixtureUrl ? describe : describe.skip;
suite('MySQL fixture through exact built CLI', () => {
  test('read-only queries, assertion failure and forbidden mutation are fail-closed', async () => {
    const opts = parseMysqlFixtureUrl(fixtureUrl!);
    if (opts.database !== 'ghostrun_fixture' || opts.user !== 'ghostrun_reader') throw new Error('Refusing non-fixture database/user');
    // Distinguish SDK connection/authentication from adapter execution.
    // Only this dedicated fixture credential is accepted above; never print URL or password.
    const { createConnection } = await import('mysql2/promise');
    try {
      const probe = await createConnection({ ...opts, connectTimeout: 5000, multipleStatements: false,
        supportBigNumbers: true, bigNumberStrings: true, allowPublicKeyRetrieval: false,
        serverPublicKey: parseMysqlFixtureServerKey(process.env.GHOSTRUN_MYSQL_TEST_URL_SERVER_PUBLIC_KEY) });
      try { await probe.query('SELECT 1'); } finally { probe.destroy(); }
    } catch (error) {
      const info = error as { code?: unknown; errno?: unknown; sqlState?: unknown; message?: unknown };
      let safe = String(info.message ?? 'no message');
      for (const value of [fixtureUrl!, opts.password, opts.user]) safe = safe.split(value).join('[REDACTED]');
      safe = safe.replace(/mysql:\/\/[^\s<>"']+/g, '[REDACTED]');
      throw new Error(`Synthetic driver connection check failed: ${String(info.code ?? '')} ${String(info.errno ?? '')} ${String(info.sqlState ?? '')} ${safe.slice(0,250)}`);
    }
    const direct = await runMysqlReadOnlyQuery('GHOSTRUN_MYSQL_TEST_URL', 'SELECT id FROM contacts WHERE tenant_id = ?', ['alpha']);
    expect(direct).toEqual([{id:'mine'}]);
    const home = mkdtempSync(join(tmpdir(), 'ghostrun-mysql-cli-'));
    const project = join(home, '.ghostrun');
    for (const d of ['data','profiles','screenshots','sessions']) mkdirSync(join(project,d), {recursive:true});
    writeFileSync(join(project,'config.json'),JSON.stringify({version:'1.0', interactionMode:'auto',policies:{allowAiInCi:'off',allowAutoRepairApply:false,requireApprovalForFlowMutation:false}}));
    writeFileSync(join(project,'profiles','mysql-fixture.json'),JSON.stringify({name:'mysql-fixture',baseUrl:'http://127.0.0.1:1',auth:{strategy:'none'},services:{mysql:{connectionSecret:'GHOSTRUN_MYSQL_TEST_URL'}}}));
    const db = new DatabaseManager({dbPath:join(project,'data','ghostrun.db'),screenshotsPath:join(project,'screenshots'),sessionsPath:join(project,'sessions')});
    const query = {id:'query', type:'action', action:'db:query',databaseEngine:'mysql',sql:'SELECT id FROM contacts WHERE tenant_id = ?',params:['alpha'],variable:'mine'};
    const check = (id:string,sql:string,params:string[],expected:string,assertType:'scalar'|'count'|'empty') =>
      ({id,type:'action',action:'db:assert',databaseEngine:'mysql',sql,params,expected,assertType});
    const next = check('assert','SELECT id FROM contacts WHERE id = ? AND tenant_id = ?',['{{mineScalar}}','alpha'],'1','count');
    const cross = check('cross','SELECT id FROM contacts WHERE id = ? AND tenant_id = ?',['other','alpha'],'','empty');
    const negative = check('bad','SELECT id FROM contacts WHERE tenant_id = ?',['alpha'],'2','count');
    const invalid = check('invalid','DELETE FROM contacts',[],'','empty');
    for (const [name,nodes] of [['mysql-pass',[query,next,cross]],['mysql-fail',[negative]],['mysql-deny',[invalid]]] as const) {
      const flow = db.createFlow({ name, graph:{nodes:[...nodes],edges:nodes.slice(1).map((node,index)=>({source:nodes[index].id,target:node.id}))} });
      const s = db.createSuite({name});db.addFlowToSuite(s.id,flow.id);
    }
    db.close();
    const cli=resolve(__dirname,'../../ghostrun.js');
    let runNumber=0;
    function run(name:string,expected:number) {
      const report=join(home,name+'-'+(++runNumber)+'.xml');
      let stdout='',stderr='',status=0;
      const env={...process.env,HOME:home,USERPROFILE:home,ANTHROPIC_API_KEY:'',GHOSTRUN_QUIET:'1'};
      try {stdout=execFileSync(process.execPath,[cli,'suite:run',name,'--profile','mysql-fixture','--ci','--no-ai','--reporter','junit','--output',report],{cwd:home,env,encoding:'utf8',timeout:30000});}
      catch(e) { const error=e as {status?:number;stdout?:string;stderr?:string};status=error.status ?? -1;stdout=String(error.stdout??'');stderr=String(error.stderr??'');}
      const xml=existsSync(report) ? readFileSync(report,'utf8') : '';
      // Deliberately synthetic fixture. Preserve a useful failure diagnosis while
      // explicitly redacting credential values and connection URLs before output.
      if (status !== expected) {
        let detail = (stdout + '\n' + stderr + '\n' + xml);
        for (const part of [fixtureUrl!, opts.password]) detail = detail.split(part).join('[REDACTED]');
        detail = detail.replace(/mysql:\/\/[^\s<>"']+/g, '[REDACTED]');
        throw new Error(`Fixture suite ${name} exit ${status} (expected ${expected}): ${detail.slice(-4500)}`);
      }
      expect(xml).toMatch(/<testcase/);
      expect(xml.includes('failure')).toBe(true);
      if(expected===0) expect(xml).toMatch(/failures="0"/); else expect(xml).toMatch(/failures="1"/);
      for(const value of ['fixture-secret-sentinel',opts.password,fixtureUrl!]) expect(stdout+stderr+xml).not.toContain(value);
    }
    run('mysql-pass',0);
    run('mysql-fail',1);
    run('mysql-deny',1);
    // Verify the denied operation did not change fixture state.
    // Re-use the passing named suite; expected row count remains intact.
    run('mysql-pass',0);
  }, 120000);
});

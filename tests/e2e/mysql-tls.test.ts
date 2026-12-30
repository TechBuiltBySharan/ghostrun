/** Live synthetic MySQL TLS proof. Never point these test variables at a real service. */
import { describe, test, expect } from 'vitest';
import { lookup } from 'node:dns/promises';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseManager } from '../../packages/database/src/manager';
import { parseMysqlTlsUrl, runMysqlReadOnlyQuery } from '../../mysql-readonly';

const names = ['GHOSTRUN_TLS_MYSQL_URL','GHOSTRUN_TLS_WRONG_HOST_URL','GHOSTRUN_TLS_PLAINTEXT_URL'] as const;
const fixtureHosts = ['mysql-staging.fixture.test','wrong-staging.fixture.test','mysql-plaintext.fixture.test'];
const tls = { mode:'verify-identity' as const, caSecret:'GHOSTRUN_TLS_MYSQL_CA' };
const suite = process.env.GHOSTRUN_TLS_MYSQL_URL ? describe : describe.skip;
suite('MySQL real verified TLS through built CLI', () => {
  test('accepts trusted identity; rejects wrong hostname, CA, missing TLS and wrong data', async () => {
    if (!process.env.GHOSTRUN_TLS_MYSQL_CA || !process.env.GHOSTRUN_TLS_WRONG_CA) throw new Error('Missing synthetic fixture CA');
    for (let i=0;i<names.length;i++) {
      const url = parseMysqlTlsUrl(process.env[names[i]] || '');
      if (url.host !== fixtureHosts[i] || url.database !== 'ghostrun_fixture' || url.user !== 'ghostrun_reader' || url.password !== 'fixture-reader-only') throw new Error('Refusing non-fixture database/user');
      const records = await lookup(url.host,{all:true});
      if (!records.length || records.some(r=>r.address !== '127.0.0.1')) throw new Error('Refusing non-loopback synthetic fixture host');
    }
    const rows = await runMysqlReadOnlyQuery(names[0], 'SELECT id FROM contacts WHERE tenant_id = ?', ['alpha'], tls);
    expect(rows).toEqual([{id:'mine'}]);
    await expect(runMysqlReadOnlyQuery(names[1], 'SELECT ?', [1], tls)).rejects.toThrow(/connect: HANDSHAKE_SSL_ERROR/);
    await expect(runMysqlReadOnlyQuery(names[0], 'SELECT ?', [1], {...tls,caSecret:'GHOSTRUN_TLS_WRONG_CA'})).rejects.toThrow(/connect: HANDSHAKE_SSL_ERROR/);
    await expect(runMysqlReadOnlyQuery(names[2], 'SELECT ?', [1], tls)).rejects.toThrow(/connect: HANDSHAKE_NO_SSL_SUPPORT/);
    await expect(runMysqlReadOnlyQuery(names[0], 'SELECT ?', [1], {...tls,caSecret:'GHOSTRUN_TLS_MISSING_CA'})).rejects.toThrow(/trusted PEM CA/);
    await expect(runMysqlReadOnlyQuery(names[0], 'SELECT ?', [1])).rejects.toThrow(/loopback/);

    const home=mkdtempSync(join(tmpdir(),'ghostrun-tls-cli-'));
    const project=join(home,'.ghostrun');
    for(const dir of ['data','profiles','screenshots','sessions']) mkdirSync(join(project,dir),{recursive:true});
    writeFileSync(join(project,'config.json'),JSON.stringify({version:'1.0',interactionMode:'auto',policies:{allowAiInCi:'off',allowAutoRepairApply:false,requireApprovalForFlowMutation:false}}));
    const setProfile = (name:string,connectionSecret:string,caSecret:string|undefined) => {
      writeFileSync(join(project,'profiles',name+'.json'),JSON.stringify({name,baseUrl:'http://127.0.0.1:1',auth:{strategy:'none'},services:{mysql:{connectionSecret,...(caSecret ? {tls:{mode:'verify-identity',caSecret}} : {})}}}));
    };
    setProfile('mysql-tls',names[0],tls.caSecret);
    setProfile('wrong-host',names[1],tls.caSecret);
    setProfile('wrong-ca',names[0],'GHOSTRUN_TLS_WRONG_CA');
    setProfile('no-tls',names[2],tls.caSecret);
    setProfile('missing-ca',names[0],'GHOSTRUN_TLS_MISSING_CA');
    setProfile('not-opted-in',names[0],undefined);
    const db=new DatabaseManager({dbPath:join(project,'data','ghostrun.db'),screenshotsPath:join(project,'screenshots'),sessionsPath:join(project,'sessions')});
    const check = (id:string,sql:string,params:string[],expected:string,assertType:'scalar'|'count'|'empty')=>({id,type:'action',action:'db:assert',databaseEngine:'mysql',sql,params,expected,assertType});
    const good = check('good','SELECT id FROM contacts WHERE tenant_id = ?',['alpha'],'mine','scalar');
    const cross = check('cross','SELECT id FROM contacts WHERE id = ? AND tenant_id = ?',['other','alpha'],'','empty');
    const query = {id:'query',type:'action',action:'db:query',databaseEngine:'mysql',sql:'SELECT id FROM contacts WHERE tenant_id = ?',params:['alpha'],variable:'mine'};
    const bound = check('bound','SELECT id FROM contacts WHERE id = ? AND tenant_id = ?',['{{mineScalar}}','alpha'],'1','count');
    const bad = check('bad','SELECT id FROM contacts WHERE tenant_id = ?',['alpha'],'2','count');
    const mutation = check('mutation','DELETE FROM contacts',[],'','empty');
    for(const [name,nodes] of [['tls-pass',[query,bound,good,cross]],['tls-data-fail',[bad]],['tls-mutation-deny',[mutation]]] as const) {
      const list=[...nodes];
      const flow=db.createFlow({name,graph:{nodes:list,edges:list.slice(1).map((node,index)=>({source:list[index].id,target:node.id}))}});
      const s=db.createSuite({name});db.addFlowToSuite(s.id,flow.id);
    }
    db.close();
    const cli=resolve(__dirname,'../../ghostrun.js');let n=0;
    function run(profile:string,suiteName:string,expected:number,reason?:string) {
      const report=join(home,'result-'+(++n)+'.xml');
      const env={...process.env,HOME:home,USERPROFILE:home,ANTHROPIC_API_KEY:'',GHOSTRUN_QUIET:'1'};
      let stdout='',stderr='',status=0;
      try {stdout=execFileSync(process.execPath,[cli,'suite:run',suiteName,'--profile',profile,'--ci','--no-ai','--reporter','junit','--output',report],{cwd:home,env,encoding:'utf8',timeout:30000});}
      catch(e) {const err=e as {status?:number;stdout?:string;stderr?:string};status=err.status??-1;stdout=String(err.stdout??'');stderr=String(err.stderr??'');}
      const xml=existsSync(report)?readFileSync(report,'utf8'):'';
      expect(status,profile+' '+suiteName).toBe(expected);
      expect(xml).toMatch(/<testcase/);
      expect(xml).toMatch(expected===0?/failures="0"/:/failures="1"/);
      if(reason) expect(xml).toContain(reason);
      for(const sensitive of ['fixture-reader-only',...names.map(k=>process.env[k]!), '-----BEGIN CERTIFICATE-----']) expect(stdout+stderr+xml).not.toContain(sensitive);
    }
    run('mysql-tls','tls-pass',0);
    run('mysql-tls','tls-data-fail',1,'MySQL fixture database assertion failed');
    run('mysql-tls','tls-mutation-deny',1,'read-only SELECT');
    run('wrong-host','tls-pass',1,'HANDSHAKE_SSL_ERROR');
    run('wrong-ca','tls-pass',1,'HANDSHAKE_SSL_ERROR');
    run('no-tls','tls-pass',1,'HANDSHAKE_NO_SSL_SUPPORT');
    run('missing-ca','tls-pass',1,'trusted PEM CA');
    run('not-opted-in','tls-pass',1,'loopback');
    run('mysql-tls','tls-pass',0);
  },180000);
});

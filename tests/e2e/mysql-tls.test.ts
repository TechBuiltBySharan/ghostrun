/** Live synthetic MySQL TLS proof. Never point these test variables at a real service. */
import { describe, test, expect } from 'vitest';
import { lookup } from 'node:dns/promises';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseManager } from '../../packages/database/src/manager';
import { parseMysqlTlsUrl, runMysqlReadOnlyQuery, prepareMysqlConnection } from '../../mysql-readonly';

const names = ['GHOSTRUN_TLS_MYSQL_URL','GHOSTRUN_TLS_WRONG_HOST_URL','GHOSTRUN_TLS_PLAINTEXT_URL'] as const;
const fixtureHosts = ['mysql-staging.fixture.test','wrong-staging.fixture.test','mysql-plaintext.fixture.test'];
const access = () => ({allowRemoteMysql:true,allowedHosts:fixtureHosts,tlsCa:process.env.GHOSTRUN_TLS_MYSQL_CA_PATH});
const suite = process.env.GHOSTRUN_TLS_MYSQL_URL ? describe : describe.skip;
suite('MySQL real verified TLS through built CLI', () => {
  test('accepts trusted identity; rejects wrong hostname, CA, missing TLS and wrong data', async () => {
    if (!process.env.GHOSTRUN_TLS_MYSQL_CA_PATH || !process.env.GHOSTRUN_TLS_WRONG_CA_PATH) throw new Error('Missing synthetic fixture CA');
    for (let i=0;i<names.length;i++) {
      const url = parseMysqlTlsUrl(process.env[names[i]] || '');
      if (url.host !== fixtureHosts[i] || url.database !== 'ghostrun_fixture' || url.user !== 'ghostrun_reader' || url.password !== 'fixture-reader-only') throw new Error('Refusing non-fixture database/user');
      const records = await lookup(url.host,{all:true});
      if (!records.length || records.some(r=>r.address !== '127.0.0.1')) throw new Error('Refusing non-loopback synthetic fixture host');
    }
    const rows = await runMysqlReadOnlyQuery(names[0], 'SELECT id FROM contacts WHERE tenant_id = ?', ['alpha'], access());
    expect(rows).toEqual([{id:'mine'}]);
    await expect(runMysqlReadOnlyQuery(names[1], 'SELECT ?', [1], access())).rejects.toThrow(/connect: HANDSHAKE_SSL_ERROR/);
    await expect(runMysqlReadOnlyQuery(names[0], 'SELECT ?', [1], {...access(),tlsCa:process.env.GHOSTRUN_TLS_WRONG_CA_PATH})).rejects.toThrow(/connect: HANDSHAKE_SSL_ERROR/);
    await expect(runMysqlReadOnlyQuery(names[2], 'SELECT ?', [1], access())).rejects.toThrow(/connect: HANDSHAKE_NO_SSL_SUPPORT/);
    await expect(runMysqlReadOnlyQuery(names[0], 'SELECT ?', [1], {...access(),tlsCa:'/nonexistent/ghostrun-fixture-ca.pem'})).rejects.toThrow(/trusted MySQL TLS PEM CA file/);
    await expect(runMysqlReadOnlyQuery(names[0], 'SELECT ?', [1])).rejects.toThrow(/allowRemoteMysql=true/);

    const writerUrl = new URL(process.env[names[0]]!);
    writerUrl.username='ghostrun_writer';
    process.env.GHOSTRUN_TLS_WRITER_URL=writerUrl.toString();
    const updaterUrl=new URL(process.env[names[0]]!);
    updaterUrl.username='ghostrun_updater';
    process.env.GHOSTRUN_TLS_UPDATER_URL=updaterUrl.toString();
    await expect(runMysqlReadOnlyQuery('GHOSTRUN_TLS_WRITER_URL','SELECT ?', [1],access())).rejects.toThrow('MYSQL_NOT_READ_ONLY');
    await expect(runMysqlReadOnlyQuery('GHOSTRUN_TLS_UPDATER_URL','SELECT ?', [1],access())).rejects.toThrow('MYSQL_NOT_READ_ONLY');
    const { createConnection } = await import('mysql2/promise');
    const writer = await createConnection(prepareMysqlConnection('GHOSTRUN_TLS_WRITER_URL',access()).config);
    try {
      await writer.query('SET SESSION TRANSACTION READ ONLY');
      await writer.query('START TRANSACTION READ ONLY');
      await expect(writer.execute('INSERT INTO contacts VALUES (?,?)',['must-not-insert','alpha'])).rejects.toMatchObject({code:'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION'});
      await writer.query('ROLLBACK');
    } finally { writer.destroy(); }
    expect(await runMysqlReadOnlyQuery(names[0],'SELECT id FROM contacts WHERE id = ?', ['must-not-insert'],access())).toEqual([]);

    const home=mkdtempSync(join(tmpdir(),'ghostrun-tls-cli-'));
    const project=join(home,'.ghostrun');
    for(const dir of ['data','profiles','screenshots','sessions']) mkdirSync(join(project,dir),{recursive:true});
    const setPolicy=(allowRemoteMysql:boolean)=>writeFileSync(join(project,'config.json'),JSON.stringify({version:'1.0',interactionMode:'auto',policies:{allowRemoteMysql,allowAiInCi:'off',allowAutoRepairApply:false,requireApprovalForFlowMutation:false}}));
    setPolicy(true);
    const setProfile = (name:string,connectionSecret:string,tlsCa:string|undefined,hosts:string[]=fixtureHosts) => {
      writeFileSync(join(project,'profiles',name+'.json'),JSON.stringify({name,baseUrl:'http://127.0.0.1:1',auth:{strategy:'none'},services:{mysql:{connectionSecret,allowedHosts:hosts,tlsCa}}}));
    };
    setProfile('mysql-tls',names[0],process.env.GHOSTRUN_TLS_MYSQL_CA_PATH);
    setProfile('wrong-host',names[1],process.env.GHOSTRUN_TLS_MYSQL_CA_PATH);
    setProfile('wrong-ca',names[0],process.env.GHOSTRUN_TLS_WRONG_CA_PATH);
    setProfile('no-tls',names[2],process.env.GHOSTRUN_TLS_MYSQL_CA_PATH);
    setProfile('missing-ca',names[0],'/nonexistent/ghostrun-fixture-ca.pem');
    setProfile('not-allowlisted',names[0],process.env.GHOSTRUN_TLS_MYSQL_CA_PATH,['wrong-staging.fixture.test']);
    setProfile('writer','GHOSTRUN_TLS_WRITER_URL',process.env.GHOSTRUN_TLS_MYSQL_CA_PATH);
    setProfile('updater','GHOSTRUN_TLS_UPDATER_URL',process.env.GHOSTRUN_TLS_MYSQL_CA_PATH);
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
      for(const sensitive of ['fixture-reader-only',...names.map(k=>process.env[k]!), '-----BEGIN CERTIFICATE-----','GRANT SELECT','GRANT INSERT','GRANT UPDATE']) expect(stdout+stderr+xml).not.toContain(sensitive);
    }
    function checkDoctor(profile:string,expected:number,markers:string[]) {
      const env={...process.env,HOME:home,USERPROFILE:home,ANTHROPIC_API_KEY:'',GHOSTRUN_QUIET:'1',NO_COLOR:'1'};
      let stdout='',stderr='',status=0;
      try {stdout=execFileSync(process.execPath,[cli,'services','doctor','--profile',profile],{cwd:home,env,encoding:'utf8',timeout:30000});}
      catch(e) {const err=e as {status?:number;stdout?:string;stderr?:string};status=err.status??-1;stdout=String(err.stdout??'');stderr=String(err.stderr??'');}
      expect(status,profile).toBe(expected);
      for (const marker of markers) expect(stdout).toContain(marker);
      for (const secret of ['fixture-reader-only',...names.map(k=>process.env[k]!), 'GRANT SELECT','-----BEGIN CERTIFICATE-----']) expect(stdout+stderr).not.toContain(secret);
    }
    checkDoctor('mysql-tls',0,['Remote MySQL host allowlisted','Remote MySQL CA source — file','Remote MySQL TLS — on','SELECT/USAGE only']);
    checkDoctor('writer',1,['Remote MySQL read-only grants','MYSQL_NOT_READ_ONLY']);
    checkDoctor('wrong-host',1,['Remote MySQL TLS','off or not verified']);
    run('mysql-tls','tls-pass',0);
    run('mysql-tls','tls-data-fail',1,'MySQL fixture database assertion failed');
    run('mysql-tls','tls-mutation-deny',1,'read-only SELECT');
    run('wrong-host','tls-pass',1,'HANDSHAKE_SSL_ERROR');
    run('wrong-ca','tls-pass',1,'HANDSHAKE_SSL_ERROR');
    run('no-tls','tls-pass',1,'HANDSHAKE_NO_SSL_SUPPORT');
    run('missing-ca','tls-pass',2,'trusted MySQL TLS PEM CA file');
    run('not-allowlisted','tls-pass',2,'not allowlisted');
    run('writer','tls-pass',1,'MYSQL_NOT_READ_ONLY');
    run('updater','tls-pass',1,'MYSQL_NOT_READ_ONLY');
    setPolicy(false);
    run('mysql-tls','tls-pass',2,'allowRemoteMysql=true');
    checkDoctor('mysql-tls',1,['Remote MySQL host allowlisted','Policy, allowlist or TLS configuration refused']);
    let directStatus=0,directOut='';
    try {directOut=execFileSync(process.execPath,[cli,'run','tls-pass','--profile','mysql-tls','--ci','--output','json','--no-ai'],{cwd:home,env:{...process.env,HOME:home,USERPROFILE:home},encoding:'utf8',timeout:30000});}
    catch(e){const x=e as {status?:number;stdout?:string};directStatus=x.status??-1;directOut=String(x.stdout??'');}
    expect(directStatus).toBe(2);
    expect(JSON.parse(directOut).error).toContain('allowRemoteMysql=true');
    setPolicy(true);
    run('mysql-tls','tls-pass',0);
  },180000);
});

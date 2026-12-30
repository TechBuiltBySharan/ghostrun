import { afterEach, describe, expect, it, vi } from 'vitest';
import { rootCertificates } from 'node:tls';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseMysqlTlsUrl, parseMysqlTrustedCa, prepareMysqlConnection, assertRemoteMysqlPolicy, runMysqlReadOnlyQuery, isReadOnlyMysqlGrantSet, validateMysqlExecutionTime } from '../../mysql-readonly';
const url='mysql://reader:test-fixture-only@staging.example.invalid:3306/fixture';
const allowed={allowRemoteMysql:true,allowedHosts:['staging.example.invalid']};
afterEach(() => vi.unstubAllEnvs());
describe('Explicit MySQL staging gate',()=>{
  it('validates URL syntax, refuses embedded insecure overrides',()=>{
    expect(parseMysqlTlsUrl(url)).toEqual({host:'staging.example.invalid',port:3306,user:'reader',password:'test-fixture-only',database:'fixture'});
    for(const bad of ['mysql://reader:sentinel@staging.example.invalid/db?ssl=false','mysql://reader:sentinel@staging.example.invalid/db#x','mysql://reader:sentinel@staging.example.invalid/db/extra','mysql://reader:sentinel@%65xample.invalid/db','mysql://reader:sentinel@localhost/db','postgres://reader:sentinel@staging.example.invalid/db']) expect(()=>parseMysqlTlsUrl(bad)).toThrow(/certificate hostname/);
  });
  it('requires project opt-in and exact allowlist with no wildcards or unverified IP identity',()=>{
    expect(()=>assertRemoteMysqlPolicy('staging.example.invalid',{})).toThrow(/allowRemoteMysql=true/);
    expect(()=>assertRemoteMysqlPolicy('staging.example.invalid',{...allowed,allowedHosts:['*.invalid']})).toThrow(/wildcards/);
    expect(()=>assertRemoteMysqlPolicy('staging.example.invalid',{...allowed,allowedHosts:['other.invalid']})).toThrow(/not allowlisted/);
    expect(()=>assertRemoteMysqlPolicy('192.0.2.1',{...allowed,allowedHosts:['192.0.2.1']})).toThrow(/IP certificate identity/);
    expect(()=>assertRemoteMysqlPolicy('staging.example.invalid',allowed)).not.toThrow();
  });
  it('supports system CA, pinned RDS bundle or a trusted PEM file, always verifying TLS identity',()=>{
    const home=mkdtempSync(join(tmpdir(),'ghostrun-ca-'));
    writeFileSync(join(home,'ca.pem'),rootCertificates[0]);
    vi.stubEnv('GHOSTRUN_TLS_TEST_URL',url);
    for(const [tlsCa,source] of [[undefined,'system'],['amazon-rds','amazon-rds'],['ca.pem','file']] as const) {
      const prepared=prepareMysqlConnection('GHOSTRUN_TLS_TEST_URL',{...allowed,tlsCa,projectRoot:home});
      expect(prepared.tlsRequired).toBe(true);expect(prepared.caSource).toBe(source);
      expect(prepared.config).toMatchObject({host:'staging.example.invalid',multipleStatements:false,allowPublicKeyRetrieval:false,ssl:{rejectUnauthorized:true,verifyIdentity:true,minVersion:'TLSv1.2',maxVersion:'TLSv1.3'}});
      expect(prepared.config).not.toHaveProperty('serverPublicKey');
      if(source==='file') expect(prepared.config.ssl?.ca).toEqual([rootCertificates[0].trim()]);
      if(source==='amazon-rds') expect(prepared.config.ssl?.ca?.length).toBeGreaterThan(0);
      if(source==='system') expect(prepared.config.ssl).not.toHaveProperty('ca');
    }
    expect(()=>prepareMysqlConnection('GHOSTRUN_TLS_TEST_URL',{...allowed,projectRoot:home,tlsCa:'no.pem'})).toThrow(/trusted MySQL TLS PEM CA file/);
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED','0');
    expect(()=>prepareMysqlConnection('GHOSTRUN_TLS_TEST_URL',allowed)).toThrow(/globally disabled/);
  });
  it('validates CA-only PEM and bounded configurable timeout',()=>{
    expect(parseMysqlTrustedCa(rootCertificates[0])).toEqual([rootCertificates[0].trim()]);
    for(const value of [undefined,'not a certificate',rootCertificates[0]+'\nsecret-sentinel','x'.repeat(262145)]) expect(()=>parseMysqlTrustedCa(value)).toThrow(/trusted PEM CA/);
    expect(validateMysqlExecutionTime(undefined)).toBe(5000);
    expect(validateMysqlExecutionTime(1000)).toBe(1000);
    for(const value of [0, -1, 1.2, '5000', 60001, NaN]) expect(()=>validateMysqlExecutionTime(value)).toThrow(/maxExecutionTimeMs/);
  });
  it('accepts only SELECT/USAGE and refuses roles, mixed or granting privileges',()=>{
    const row=(value:string)=>({'Grants for fixture':value});
    expect(isReadOnlyMysqlGrantSet([row('GRANT USAGE ON *.* TO `reader`@`%`'),row('GRANT SELECT ON `fixture`.* TO `reader`@`%`')])).toBe(true);
    expect(isReadOnlyMysqlGrantSet([row('GRANT SELECT (`id`, `name`) ON `fixture`.`contacts` TO `reader`@`%`')])).toBe(true);
    for(const privilege of ['GRANT SELECT, INSERT ON fixture.* TO reader','GRANT UPDATE ON fixture.* TO reader','GRANT ALL PRIVILEGES ON fixture.* TO reader','GRANT SELECT ON fixture.* TO reader WITH GRANT OPTION','GRANT `some_role` TO `reader`@`%`','GRANT PROXY ON fixture TO reader']) expect(isReadOnlyMysqlGrantSet([row(privilege)])).toBe(false);
    expect(isReadOnlyMysqlGrantSet([])).toBe(false);
  });
  it('fails before opening remote connections without project policy and denies mutations',async()=>{
    vi.stubEnv('GHOSTRUN_TLS_TEST_URL',url);
    await expect(runMysqlReadOnlyQuery('GHOSTRUN_TLS_TEST_URL','SELECT ?', [1])).rejects.toThrow(/allowRemoteMysql=true/);
    await expect(runMysqlReadOnlyQuery('GHOSTRUN_TLS_TEST_URL','SELECT ?', [1],{...allowed,allowedHosts:['wrong.invalid']})).rejects.toThrow(/not allowlisted/);
    await expect(runMysqlReadOnlyQuery('GHOSTRUN_TLS_TEST_URL','DELETE FROM contacts',[],allowed)).rejects.toThrow(/read-only SELECT/);
  });
});

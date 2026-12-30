import { afterEach, describe, expect, it, vi } from 'vitest';
import { rootCertificates } from 'node:tls';
import { parseMysqlTlsUrl, parseMysqlTrustedCa, prepareMysqlConnection, validateMysqlTlsConfig, runMysqlReadOnlyQuery } from '../../mysql-readonly';
import { resolveDbService } from '../../service-bridge';

const tls = {mode: 'verify-identity' as const, caSecret: 'GHOSTRUN_TLS_TEST_CA'};
const url = 'mysql://reader:test-fixture-only@staging.example.invalid:3306/fixture';
afterEach(() => vi.unstubAllEnvs());

describe('Explicit MySQL TLS identity gate', () => {
  it('parses a DNS name, port and credentials without accepting URL options', () => {
    expect(parseMysqlTlsUrl(url)).toEqual({host:'staging.example.invalid',port:3306,user:'reader',password:'test-fixture-only',database:'fixture'});
    for (const bad of [
      'mysql://reader:sentinel@127.0.0.1/db','mysql://reader:sentinel@[::1]/db','mysql://reader:sentinel@localhost/db',
      'mysql://reader:sentinel@127.1/db','mysql://reader:sentinel@staging.example.invalid/db?ssl=false',
      'mysql://reader:sentinel@staging.example.invalid/db#x','mysql://reader:sentinel@staging.example.invalid/db/extra',
      'mysql://reader:sentinel@staging.example.invalid./db','mysql://reader:sentinel@%65xample.invalid/db',
      'mysql://reader:sentinel@staging.-invalid/db','postgres://reader:sentinel@staging.example.invalid/db'
    ]) {
      expect(() => parseMysqlTlsUrl(bad)).toThrow('MySQL TLS requires a credentialed mysql URL with a DNS certificate hostname and no URL options');
    }
  });
  it('requires an explicit exact mode and named CA; no insecure mode or arbitrary driver options', () => {
    expect(validateMysqlTlsConfig(undefined)).toBeUndefined();
    expect(validateMysqlTlsConfig(tls)).toEqual(tls);
    for (const bad of [null, false, {}, {mode:'prefer',caSecret:'GHOSTRUN_TLS_TEST_CA'},
      {mode:'verify-identity',caSecret:'bad secret'}, {...tls,rejectUnauthorized:false}, {...tls,verifyIdentity:false}]) {
      expect(() => validateMysqlTlsConfig(bad)).toThrow();
    }
  });
  it('accepts PEM CA bundles, rejects missing or malformed PEM and embedded non-certificate content', () => {
    const ca = rootCertificates[0];
    expect(parseMysqlTrustedCa(ca)).toEqual([ca.trim()]);
    expect(parseMysqlTrustedCa(ca + '\n' + rootCertificates[1])).toHaveLength(2);
    for (const value of [undefined, 'not a certificate', ca + '\nsecret-sentinel', 'x'.repeat(262145)]) {
      expect(() => parseMysqlTrustedCa(value)).toThrow('MySQL TLS requires an independently trusted PEM CA certificate bundle');
    }
  });
  it('prepares verified TLS with no password key retrieval or plaintext fallback', () => {
    vi.stubEnv('GHOSTRUN_TLS_TEST_URL',url);
    vi.stubEnv('GHOSTRUN_TLS_TEST_CA',rootCertificates[0]);
    const prepared = prepareMysqlConnection('GHOSTRUN_TLS_TEST_URL', tls);
    expect(prepared.tlsRequired).toBe(true);
    expect(prepared.config).toMatchObject({host:'staging.example.invalid',multipleStatements:false,allowPublicKeyRetrieval:false,
      ssl:{ca:[rootCertificates[0].trim()],rejectUnauthorized:true,verifyIdentity:true,minVersion:'TLSv1.2',maxVersion:'TLSv1.3'}});
    expect(prepared.config).not.toHaveProperty('serverPublicKey');
    expect(() => prepareMysqlConnection('GHOSTRUN_TLS_TEST_URL')).toThrow(/loopback/);
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED','0');
    expect(() => prepareMysqlConnection('GHOSTRUN_TLS_TEST_URL',tls)).toThrow('Refusing globally disabled TLS verification');
  });
  it('fails before opening a remote connection when CA missing and preserves profile resolution', async () => {
    vi.stubEnv('GHOSTRUN_TLS_TEST_URL',url);
    vi.stubEnv('GHOSTRUN_TLS_TEST_CA','');
    expect(resolveDbService({mysql:{connectionSecret:'GHOSTRUN_TLS_TEST_URL',tls}},'mysql')).toEqual({engine:'mysql',connectionSecret:'GHOSTRUN_TLS_TEST_URL',mysqlTls:tls});
    await expect(runMysqlReadOnlyQuery('GHOSTRUN_TLS_TEST_URL','SELECT ?', [1],tls)).rejects.toThrow(/trusted PEM CA/);
    await expect(runMysqlReadOnlyQuery('GHOSTRUN_TLS_TEST_URL','DELETE FROM contacts',[],tls)).rejects.toThrow(/read-only SELECT/);
  });
});

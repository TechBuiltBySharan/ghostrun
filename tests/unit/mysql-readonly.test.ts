import { describe, expect, it } from 'vitest';
import { parseMysqlFixtureUrl, parseMysqlFixtureServerKey, validateMysqlSelect, runMysqlReadOnlyQuery } from '../../mysql-readonly';
import { generateKeyPairSync } from 'node:crypto';
import { resolveDbService } from '../../service-bridge';

describe('MySQL local read-only adapter', () => {
  it('supports bound SELECT values and simple aggregate predicates', () => {
    expect(() => validateMysqlSelect('SELECT id FROM contacts WHERE tenant_id = ? AND active = ?', ['alpha', true])).not.toThrow();
    expect(() => validateMysqlSelect('SELECT COUNT(*) AS n FROM contacts WHERE tenant_id IN (?, ?)', ['alpha', 'beta'])).not.toThrow();
  });
  it.each([
    'DELETE FROM contacts', 'UPDATE contacts SET id=1', 'SELECT 1; SELECT 2',
    'SELECT 1 INTO OUTFILE /tmp/file', 'SELECT LOAD_FILE(?)', 'SELECT SLEEP(?)',
    'SELECT db.some_udf(?)', 'SELECT `some_udf`(?)', 'SELECT @x:=1',
    'SELECT 1 /*comment*/', 'SELECT id FROM contacts FOR UPDATE',
    'SELECT id FROM contacts WHERE tenant_id = {{tenant}}', "SELECT 'literal'",
    'SELECT id FROM contacts UNION SELECT id FROM other', 'SELECT 1 --comment',
  ])('rejects unsupported statement: %s', sql => expect(() => validateMysqlSelect(sql, [])).toThrow());
  it('rejects object, nonfinite and oversized parameters', () => {
    for (const val of [{id: 1}, Infinity, 'x'.repeat(16385), undefined]) {
      expect(() => validateMysqlSelect('SELECT ?', [val])).toThrow();
    }
  });
  it('restricts endpoints to literal loopback; never leaks rejected URL or password', () => {
    const local = parseMysqlFixtureUrl('mysql://qa:fixture%20only@127.0.0.1:33060/ghostrun_fixture');
    expect(local).toEqual({ host: '127.0.0.1', port: 33060, user: 'qa', password: 'fixture only', database: 'ghostrun_fixture' });
    for (const url of ['mysql://user:secret-sentinel@example.invalid/db', 'mysql://user:secret-sentinel@localhost/db',
      'mysql://qa:test@127.0.0.1/db?ssl=false', 'postgres://qa:test@127.0.0.1/db', 'mysql://qa:test@127.0.0.1/db/extra']) {
      expect(() => parseMysqlFixtureUrl(url)).toThrow('Expected an explicit loopback MySQL fixture connection URL');
    }
  });
  it('resolves a single configured engine, rejects ambiguity and no fallback', () => {
    const s = { postgres: { connectionSecret: 'PG_FIXTURE' }, mysql: { connectionSecret: 'MYSQL_FIXTURE' } };
    expect(resolveDbService({postgres:s.postgres}, undefined)).toEqual({engine:'postgres',connectionSecret:'PG_FIXTURE'});
    expect(resolveDbService({mysql:s.mysql}, undefined)).toEqual({engine:'mysql',connectionSecret:'MYSQL_FIXTURE'});
    expect(resolveDbService(s,'mysql')).toEqual({engine:'mysql',connectionSecret:'MYSQL_FIXTURE'});
    expect(() => resolveDbService(s,undefined)).toThrow(/Choose databaseEngine/);
    expect(() => resolveDbService({postgres:s.postgres},'mysql')).toThrow(/Missing profile.services.mysql/);
    expect(() => resolveDbService(s,'sqlite')).toThrow(/Invalid databaseEngine/);
  });
  it('requires an independently trusted RSA public key of at least 2048 bits', () => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = publicKey.export({type:'spki',format:'pem'}).toString();
    expect(parseMysqlFixtureServerKey(pem).asymmetricKeyType).toBe('rsa');
    for (const value of [undefined, 'not a key', privateKey.export({type:'pkcs8',format:'pem'}).toString()]) {
      expect(() => parseMysqlFixtureServerKey(value)).toThrow('A trusted MySQL fixture RSA public key is required');
    }
  });
  it('fails closed before connecting without an explicit local URL', async () => {
    await expect(runMysqlReadOnlyQuery('NO_SUCH_GHOSTRUN_MYSQL_FIXTURE', 'SELECT ?', [1])).rejects.toThrow('MySQL fixture connection secret is not set');
    await expect(runMysqlReadOnlyQuery('SECRET_URL_WITH_SPACES!', 'SELECT ?', [1])).rejects.toThrow('Invalid MySQL fixture secret reference');
  });
});

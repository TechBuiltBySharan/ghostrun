// Experimental MySQL read-only checks: local fixtures or explicitly verified TLS staging.
// The database credential MUST independently have SELECT-only grants.
// This conservative grammar is not an authorization boundary or SQL parser.
import { createPublicKey, X509Certificate } from 'node:crypto';
import { isIP } from 'node:net';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import awsSslProfiles from 'aws-ssl-profiles';

export class MysqlConfigError extends Error {
  readonly exitCode = 2;
}
type MysqlCaSource = 'system' | 'amazon-rds' | 'file';
export interface MysqlAccessOptions {
  allowRemoteMysql?: boolean;
  allowedHosts?: unknown;
  tlsCa?: unknown;
  maxExecutionTimeMs?: unknown;
  projectRoot?: string;
}
const VALID_ENV = /^[A-Z][A-Z0-9_]{0,127}$/;


const ACCEPTED_PARENS = new Set([
  'SELECT','IN','NOT','EXISTS','AND','OR','WHERE','HAVING','ON','WHEN','THEN','ELSE','FROM','JOIN','AS',
  'COUNT','SUM','MIN','MAX','AVG','COALESCE','NULLIF','CAST','ABS','ROUND','LOWER','UPPER','LENGTH','CHAR_LENGTH',
]);
export type MysqlParameter = string | boolean | number | null;
export function validateMysqlSelect(sql: string, params: unknown[]): asserts params is MysqlParameter[] {
  if (typeof sql !== 'string' || !sql.length || sql.length > 16384 ||
      !/^\s*SELECT\b/i.test(sql) || /[^\x09\x0a\x0d\x20-\x7e]/.test(sql) ||
      /[;@'"\\{}]|\/\*|\*\/|--|#|:=/.test(sql) ||
      /\b(?:INTO|FOR|LOCK|CALL|PROCEDURE|OUTFILE|DUMPFILE|UNION)\b/i.test(sql)) {
    throw new Error('MySQL fixture steps accept one read-only SELECT with bound parameters');
  }
  for (const match of sql.matchAll(/([\w.$`]+)\s*\(/g)) {
    if (!ACCEPTED_PARENS.has(match[1].toUpperCase())) throw new Error('Unsupported MySQL fixture SELECT syntax');
  }
  if (!Array.isArray(params) || params.length > 100 || params.some(v => v !== null && typeof v !== 'boolean' &&
      !(typeof v === 'string' && v.length <= 16384) && !(typeof v === 'number' && Number.isFinite(v)))) {
    throw new Error('Invalid MySQL fixture parameters');
  }
}
export function parseMysqlFixtureUrl(value: string): {host: string; port: number; user: string; password: string; database: string} {
  try {
    const url = new URL(value);
    if (url.protocol !== 'mysql:' || !['127.0.0.1','[::1]'].includes(url.hostname) ||
        !url.username || !url.password || !/^\/[A-Za-z0-9_]+$/.test(url.pathname) || url.search || url.hash) throw new Error();
    const port=Number(url.port || 3306);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error();
    return {host: url.hostname === '[::1]' ? '::1' : url.hostname, port, user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password), database: url.pathname.slice(1)};
  } catch { throw new Error('Expected an explicit loopback MySQL fixture connection URL'); }
}

// MySQL is a non-special URL scheme. Explicitly validate DNS labels rather
// than accepting URL driver query options, wildcard hosts or ambiguous names.
function validDnsHost(host: string): boolean {
  return host.length <= 253 && host.includes('.') &&
    host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
    /[a-z]/.test(host.split('.').at(-1) || '');
}
function canonicalHost(host: string): string {
  const name = host.toLowerCase();
  return name.startsWith('[') && name.endsWith(']') ? name.slice(1,-1) : name;
}
export function parseMysqlTlsUrl(value: string): ReturnType<typeof parseMysqlFixtureUrl> {
  try {
    const url = new URL(value);
    const host = canonicalHost(url.hostname);
    if (url.protocol !== 'mysql:' || !url.username || !url.password ||
        !/^\/[A-Za-z0-9_]+$/.test(url.pathname) || url.search || url.hash ||
        (!isIP(host) && !validDnsHost(host))) throw new Error();
    const port = Number(url.port || 3306);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error();
    return { host, port, user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: url.pathname.slice(1) };
  } catch { throw new MysqlConfigError('MySQL TLS requires a credentialed mysql URL with a certificate hostname and no URL options'); }
}

export function assertRemoteMysqlPolicy(host: string, access: MysqlAccessOptions): void {
  if (access.allowRemoteMysql !== true) throw new MysqlConfigError('Remote MySQL requires project policies.allowRemoteMysql=true');
  if (!Array.isArray(access.allowedHosts) || !access.allowedHosts.length || access.allowedHosts.length > 100 ||
      access.allowedHosts.some(value => typeof value !== 'string' || value.trim() !== value ||
        (!isIP(canonicalHost(value)) && !validDnsHost(canonicalHost(value))))) {
    throw new MysqlConfigError('Remote MySQL requires exact profile.services.mysql.allowedHosts entries; wildcards are not allowed');
  }
  if (!access.allowedHosts.some(value => canonicalHost(value as string) === host)) throw new MysqlConfigError('Remote MySQL host is not allowlisted');
  // mysql2 3.27 skips SNI and its explicit peer identity callback for literal
  // IP addresses. Until IP SAN verification before credentials is proven,
  // even an allowlisted IP is refused, never silently accepted.
  if (isIP(host)) throw new MysqlConfigError('Remote MySQL IP certificate identity is not supported; use an allowlisted DNS certificate hostname');
}

export function parseMysqlTrustedCa(value: string | undefined): string[] {
  try {
    if (!value || Buffer.byteLength(value) > 262144) throw new Error();
    const certificates = value.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
    if (!certificates?.length || value.replace(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g, '').trim()) throw new Error();
    for (const pem of certificates) {
      const certificate = new X509Certificate(pem);
      if (!certificate.ca) throw new Error();
    }
    return certificates;
  } catch { throw new MysqlConfigError('MySQL TLS requires an independently trusted PEM CA certificate bundle'); }
}

// MySQL 8.4 caching_sha2_password requires an independently trusted key
// for full authentication on an unencrypted local connection. Never retrieve
// an unauthenticated key. This is not TLS and does not protect remote traffic.
export function parseMysqlFixtureServerKey(value: string | undefined) {
  try {
    if (!value || value.length > 8192 || !value.trim().startsWith('-----BEGIN PUBLIC KEY-----')) throw new Error();
    const key = createPublicKey(value);
    if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw new Error();
    return key;
  } catch { throw new Error('A trusted MySQL fixture RSA public key is required'); }
}

function resolveCa(access: MysqlAccessOptions): { source: MysqlCaSource; ca?: string[] } {
  if (access.tlsCa === undefined) return { source: 'system' };
  if (access.tlsCa === 'amazon-rds') return { source: 'amazon-rds', ca: [...awsSslProfiles.ca] };
  if (typeof access.tlsCa !== 'string' || !access.tlsCa.trim() || access.tlsCa.includes('\0')) {
    throw new MysqlConfigError('Invalid MySQL TLS CA source');
  }
  try {
    const file = resolve(access.projectRoot || process.cwd(), access.tlsCa);
    const info = statSync(file);
    if (!info.isFile() || info.size > 262144 || info.size === 0) throw new Error();
    return { source: 'file', ca: parseMysqlTrustedCa(readFileSync(file,'utf8')) };
  } catch { throw new MysqlConfigError('Missing or invalid trusted MySQL TLS PEM CA file'); }
}

export function validateMysqlExecutionTime(value: unknown): number {
  if (value === undefined) return 5000;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 60000) {
    throw new MysqlConfigError('MySQL maxExecutionTimeMs must be an integer from 1 to 60000');
  }
  return value;
}

export function isReadOnlyMysqlGrantSet(rows: unknown): boolean {
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 1000) return false;
  return rows.every(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
    const values = Object.values(row);
    if (values.length !== 1 || typeof values[0] !== 'string') return false;
    const grant = values[0];
    // Deny roles, dynamic privileges, ALL, mixed privileges, PROXY,
    // grant/admin option and unrecognized syntax. Do not report grant text.
    return /^GRANT\s+(?:USAGE|SELECT(?:\s*\([^)]*\))?)\s+ON\s+.+?\s+TO\s+.+$/i.test(grant) &&
      !/\bWITH\s+(?:GRANT|ADMIN)\s+OPTION\b|[\r\n;]/i.test(grant);
  });
}

export function isMysqlLoopbackUrl(value: string | undefined): boolean {
  try { const url = new URL(value || ''); return url.protocol === 'mysql:' && ['127.0.0.1','[::1]'].includes(url.hostname); }
  catch { return false; }
}

export function prepareMysqlConnection(connectionSecret: string, access: MysqlAccessOptions = {}) {
  if (!VALID_ENV.test(connectionSecret)) throw new MysqlConfigError('Invalid MySQL fixture secret reference');
  const value = process.env[connectionSecret];
  if (!value) throw new MysqlConfigError('MySQL fixture connection secret is not set');
  const loopback = isMysqlLoopbackUrl(value);
  const config = loopback ? parseMysqlFixtureUrl(value) : parseMysqlTlsUrl(value);
  const common = { ...config, connectTimeout: 5000, multipleStatements: false,
    supportBigNumbers: true, bigNumberStrings: true, allowPublicKeyRetrieval: false };
  if (!loopback) {
    assertRemoteMysqlPolicy(config.host, access);
    if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new MysqlConfigError('Refusing globally disabled TLS verification');
    const ca = resolveCa(access);
    const maxExecutionTimeMs = validateMysqlExecutionTime(access.maxExecutionTimeMs);
    return { config: { ...common, ssl: { ...(ca.ca ? {ca: ca.ca} : {}), rejectUnauthorized: true, verifyIdentity: true,
      minVersion: 'TLSv1.2', maxVersion: 'TLSv1.3' } }, tlsRequired: true as const, caSource: ca.source, maxExecutionTimeMs };
  }
  const serverPublicKey = parseMysqlFixtureServerKey(process.env[connectionSecret + '_SERVER_PUBLIC_KEY']);
  return { config: { ...common, serverPublicKey }, tlsRequired: false as const, caSource: null, maxExecutionTimeMs: 5000 };
}

type MysqlConnection = Awaited<ReturnType<typeof import('mysql2/promise').createConnection>>;
async function verifyTlsSession(connection: MysqlConnection): Promise<void> {
  const [status] = await connection.query("SHOW SESSION STATUS WHERE Variable_name IN ('Ssl_cipher', 'Ssl_version')");
  if (!Array.isArray(status)) throw new Error('MYSQL_TLS_NOT_VERIFIED');
  const values = new Map((status as Array<{Variable_name: string; Value: string}>).map(row => [row.Variable_name, row.Value]));
  if (!values.get('Ssl_cipher') || !['TLSv1.2','TLSv1.3'].includes(values.get('Ssl_version') || '')) throw new Error('MYSQL_TLS_NOT_VERIFIED');
}
async function verifyReadonlyGrants(connection: MysqlConnection): Promise<void> {
  const [grants] = await connection.query('SHOW GRANTS FOR CURRENT_USER()');
  if (!isReadOnlyMysqlGrantSet(grants)) throw Object.assign(new Error('MYSQL_NOT_READ_ONLY'), { code:'MYSQL_NOT_READ_ONLY' });
}

// Checks only a configured authorized remote endpoint; never SQL user data.
export async function inspectMysqlRemote(connectionSecret: string, access: MysqlAccessOptions): Promise<{
  remote: boolean; allowed: boolean; caSource: MysqlCaSource | null; tlsVerified: boolean; readonlyVerified: boolean; configError?: boolean; refusedPrivileges?: boolean;
}> {
  const result = {remote:true,allowed:false,caSource:null as MysqlCaSource|null,tlsVerified:false,readonlyVerified:false,configError:false,refusedPrivileges:false};
  let prepared;
  try { prepared = prepareMysqlConnection(connectionSecret, access); }
  catch { return {...result,configError:true}; }
  if (!prepared.tlsRequired) return {...result,remote:false};
  result.allowed=true; result.caSource=prepared.caSource;
  let connection: MysqlConnection|undefined;
  let timer: ReturnType<typeof setTimeout>|undefined;
  try {
    const { createConnection } = await import('mysql2/promise');
    connection = await createConnection(prepared.config);
    timer=setTimeout(()=>connection?.destroy(),5000);
    await verifyTlsSession(connection); result.tlsVerified=true;
    await verifyReadonlyGrants(connection); result.readonlyVerified=true;
  } catch (error) {
    result.refusedPrivileges=!!error && typeof error==='object' && 'code' in error && error.code==='MYSQL_NOT_READ_ONLY';
  } finally { if(timer)clearTimeout(timer);connection?.destroy(); }
  return result;
}

export async function runMysqlReadOnlyQuery(connectionSecret: string, sql: string, params: unknown[], access: MysqlAccessOptions = {}): Promise<Record<string, unknown>[]> {
  validateMysqlSelect(sql, params);
  const prepared = prepareMysqlConnection(connectionSecret, access);
  let phase = 'driver';
  try {
    const { createConnection } = await import('mysql2/promise');
    phase = 'connect';
    const connection = await createConnection(prepared.config);
    // A distinct session is destroyed after the deadline, never pooled or reused.
    const deadline = setTimeout(() => connection.destroy(), prepared.tlsRequired ? Math.max(5000, prepared.maxExecutionTimeMs+2000) : 5000);
    try {
      if (prepared.tlsRequired) {
        phase = 'tls-session'; await verifyTlsSession(connection);
        phase = 'grants'; await verifyReadonlyGrants(connection);
        phase = 'configure';
        await connection.query('SET SESSION TRANSACTION READ ONLY');
        await connection.query('SET SESSION max_execution_time = ?', [prepared.maxExecutionTimeMs]);
      }
      phase = 'configure';
      await connection.query('SET SESSION sql_select_limit = 1000');
      phase = 'transaction';
      await connection.query('START TRANSACTION READ ONLY');
      phase = 'execute';
      const [rows] = await connection.execute(sql, params);
      phase = 'result';
      if (!Array.isArray(rows) || rows.length > 1000 || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) throw new Error();
      if (Buffer.byteLength(JSON.stringify(rows), 'utf8') > 262144) throw new Error();
      return rows as Record<string, unknown>[];
    } finally { clearTimeout(deadline); connection.destroy(); }
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    if (phase === 'grants') throw new Error('MYSQL_NOT_READ_ONLY');
    const known = new Set(['ER_ACCESS_DENIED_ERROR','ER_DBACCESS_DENIED_ERROR','ER_NOT_SUPPORTED_AUTH_MODE',
      'ER_UNKNOWN_SYSTEM_VARIABLE','ER_PARSE_ERROR','ER_TABLEACCESS_DENIED_ERROR','ER_SPECIFIC_ACCESS_DENIED_ERROR',
      'ER_WRONG_ARGUMENTS','ER_NOT_SUPPORTED_YET','ER_BAD_DB_ERROR','ECONNREFUSED','ETIMEDOUT',
      'PROTOCOL_CONNECTION_LOST','ER_NO_SUCH_TABLE','ER_BAD_FIELD_ERROR','PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED',
      'HANDSHAKE_NO_SSL_SUPPORT','HANDSHAKE_SSL_ERROR','ER_SECURE_TRANSPORT_REQUIRED']);
    const suffix = typeof code === 'string' && known.has(code) ? ': ' + code : '';
    throw new Error('MySQL fixture read-only query failed (' + phase + suffix + ')');
  }
}

// Experimental MySQL read-only checks: local fixtures or explicitly verified TLS staging.
// The database credential MUST independently have SELECT-only grants.
// This conservative grammar is not an authorization boundary or SQL parser.
import { createPublicKey, X509Certificate } from 'node:crypto';
import { isIP } from 'node:net';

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

export type MysqlTlsConfig = { mode: 'verify-identity'; caSecret: string };
const VALID_ENV = /^[A-Z][A-Z0-9_]{0,127}$/;

// The profile is an explicit operator choice. Missing means the original
// loopback-only fixture mode, not opportunistic encryption or remote fallback.
export function validateMysqlTlsConfig(value: unknown): MysqlTlsConfig | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid MySQL TLS configuration');
  const config = value as Record<string, unknown>;
  if (Object.keys(config).length !== 2 || config.mode !== 'verify-identity' ||
      typeof config.caSecret !== 'string' || !VALID_ENV.test(config.caSecret)) {
    throw new Error('MySQL TLS requires mode verify-identity and a trusted CA environment reference');
  }
  return { mode: 'verify-identity', caSecret: config.caSecret };
}

export function parseMysqlTlsUrl(value: string): ReturnType<typeof parseMysqlFixtureUrl> {
  try {
    const url = new URL(value);
    // Use DNS identities only: mysql2 3.27 does not explicitly perform its
    // hostname verification callback for a literal IP. Never substitute an IP.
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'mysql:' || !url.username || !url.password ||
        !/^\/[A-Za-z0-9_]+$/.test(url.pathname) || url.search || url.hash ||
        isIP(host) || host.length > 253 || !host.includes('.') ||
        !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
        !/[a-z]/.test(host.split('.').at(-1) || '')) throw new Error();
    const port = Number(url.port || 3306);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error();
    return { host, port, user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: url.pathname.slice(1) };
  } catch { throw new Error('MySQL TLS requires a credentialed mysql URL with a DNS certificate hostname and no URL options'); }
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
  } catch { throw new Error('MySQL TLS requires an independently trusted PEM CA certificate bundle'); }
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

export function prepareMysqlConnection(connectionSecret: string, tlsValue?: unknown) {
  const tls = validateMysqlTlsConfig(tlsValue);
  if (!VALID_ENV.test(connectionSecret)) throw new Error('Invalid MySQL fixture secret reference');
  const value = process.env[connectionSecret];
  if (!value) throw new Error('MySQL fixture connection secret is not set');
  const config = tls ? parseMysqlTlsUrl(value) : parseMysqlFixtureUrl(value);
  const common = { ...config, connectTimeout: 5000, multipleStatements: false,
    supportBigNumbers: true, bigNumberStrings: true, allowPublicKeyRetrieval: false };
  if (tls) {
    if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new Error('Refusing globally disabled TLS verification');
    const ca = parseMysqlTrustedCa(process.env[tls.caSecret]);
    return { config: { ...common, ssl: { ca, rejectUnauthorized: true, verifyIdentity: true,
      minVersion: 'TLSv1.2', maxVersion: 'TLSv1.3' } }, tlsRequired: true };
  }
  const serverPublicKey = parseMysqlFixtureServerKey(process.env[connectionSecret + '_SERVER_PUBLIC_KEY']);
  return { config: { ...common, serverPublicKey }, tlsRequired: false };
}

export async function runMysqlReadOnlyQuery(connectionSecret: string, sql: string, params: unknown[], tls?: unknown): Promise<Record<string, unknown>[]> {
  validateMysqlSelect(sql, params);
  const prepared = prepareMysqlConnection(connectionSecret, tls);
  let phase = 'driver';
  try {
    const { createConnection } = await import('mysql2/promise');
    phase = 'connect';
    const connection = await createConnection(prepared.config);
    // Cancel by closing the dedicated connection; no mutating cleanup on a user database.
    const deadline = setTimeout(() => connection.destroy(), 5000);
    try {
      if (prepared.tlsRequired) {
        phase = 'tls-session';
        const [status] = await connection.query("SHOW SESSION STATUS WHERE Variable_name IN ('Ssl_cipher', 'Ssl_version')");
        if (!Array.isArray(status)) throw new Error();
        const values = new Map((status as Array<{Variable_name: string; Value: string}>).map(row => [row.Variable_name, row.Value]));
        if (!values.get('Ssl_cipher') || !['TLSv1.2','TLSv1.3'].includes(values.get('Ssl_version') || '')) throw new Error();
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
    // Expose only a fixed phase and allowlisted machine code, never the driver's message.
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    const known = new Set(['ER_ACCESS_DENIED_ERROR','ER_DBACCESS_DENIED_ERROR','ER_NOT_SUPPORTED_AUTH_MODE',
      'ER_UNKNOWN_SYSTEM_VARIABLE','ER_PARSE_ERROR','ER_TABLEACCESS_DENIED_ERROR','ER_SPECIFIC_ACCESS_DENIED_ERROR',
      'ER_WRONG_ARGUMENTS','ER_NOT_SUPPORTED_YET','ER_BAD_DB_ERROR','ECONNREFUSED','ETIMEDOUT',
      'PROTOCOL_CONNECTION_LOST','ER_NO_SUCH_TABLE','ER_BAD_FIELD_ERROR','PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED','HANDSHAKE_NO_SSL_SUPPORT','HANDSHAKE_SSL_ERROR','ER_SECURE_TRANSPORT_REQUIRED']);
    const suffix = typeof code === 'string' && known.has(code) ? ': ' + code : '';
    throw new Error('MySQL fixture read-only query failed (' + phase + suffix + ')');
  }
}

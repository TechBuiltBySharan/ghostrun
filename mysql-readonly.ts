// Experimental MySQL read-only checks for an explicit local test fixture.
// The database credential MUST independently have SELECT-only grants.
// This conservative grammar is not an authorization boundary or SQL parser.
import { createPublicKey } from 'node:crypto';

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

export async function runMysqlReadOnlyQuery(connectionSecret: string, sql: string, params: unknown[]): Promise<Record<string, unknown>[]> {
  validateMysqlSelect(sql, params);
  if (!/^[A-Z][A-Z0-9_]{0,127}$/.test(connectionSecret)) throw new Error('Invalid MySQL fixture secret reference');
  const value = process.env[connectionSecret];
  if (!value) throw new Error('MySQL fixture connection secret is not set');
  const config = parseMysqlFixtureUrl(value);
  const serverPublicKey = parseMysqlFixtureServerKey(process.env[connectionSecret + '_SERVER_PUBLIC_KEY']);
  let phase = 'driver';
  try {
    const { createConnection } = await import('mysql2/promise');
    phase = 'connect';
    const connection = await createConnection({ ...config, connectTimeout: 5000, multipleStatements: false,
      supportBigNumbers: true, bigNumberStrings: true, serverPublicKey, allowPublicKeyRetrieval: false });
    // Cancel by closing the dedicated connection; no mutating cleanup on a user database.
    const deadline = setTimeout(() => connection.destroy(), 5000);
    try {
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
      'PROTOCOL_CONNECTION_LOST','ER_NO_SUCH_TABLE','ER_BAD_FIELD_ERROR','PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED']);
    const suffix = typeof code === 'string' && known.has(code) ? ': ' + code : '';
    throw new Error('MySQL fixture read-only query failed (' + phase + suffix + ')');
  }
}

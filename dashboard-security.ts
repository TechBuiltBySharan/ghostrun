import { timingSafeEqual } from 'node:crypto';

export interface DashboardRequestEvidence {
  host?: string;
  origin?: string;
  fetchSite?: string;
  port: number;
  stateChanging: boolean;
  expectedToken: string;
  providedToken?: string;
}

/** A local browser-origin/CSRF boundary, not authentication of local users. */
export function evaluateDashboardRequest(input: DashboardRequestEvidence) {
  const hosts = new Set([`127.0.0.1:${input.port}`, `localhost:${input.port}`]);
  const host = (input.host || '').toLowerCase();
  if (!hosts.has(host)) return { ok: false as const, error: 'Untrusted dashboard host' };
  if (input.origin !== undefined && input.origin !== `http://${host}`) {
    return { ok: false as const, error: 'Cross-origin dashboard request blocked' };
  }
  if (input.fetchSite === 'cross-site' || input.fetchSite === 'same-site') {
    return { ok: false as const, error: 'Cross-origin dashboard request blocked' };
  }
  if (input.stateChanging) {
    const expected = Buffer.from(input.expectedToken);
    const provided = Buffer.from(input.providedToken || '');
    if (!expected.length || provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      return { ok: false as const, error: 'Missing dashboard request token' };
    }
  }
  return { ok: true as const };
}

export function dashboardSecurityHeaders(nonce?: string) {
  const scriptPolicy = nonce ? `'nonce-${nonce}'` : "'none'";
  return {
    'Content-Security-Policy': `default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; script-src ${scriptPolicy}; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'no-store',
  } as const;
}

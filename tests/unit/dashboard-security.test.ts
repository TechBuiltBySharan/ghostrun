import { describe, expect, it } from 'vitest';
import { dashboardSecurityHeaders, evaluateDashboardRequest } from '../../dashboard-security';

const policy = (overrides: Partial<Parameters<typeof evaluateDashboardRequest>[0]> = {}) =>
  evaluateDashboardRequest({
    host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173',
    port: 4173, stateChanging: false, expectedToken: 'a'.repeat(64), ...overrides,
  });

describe('dashboard request policy', () => {
  it('accepts exact loopback hosts and same-origin reads', () => {
    expect(policy().ok).toBe(true);
    expect(policy({ host: 'localhost:4173', origin: 'http://localhost:4173' }).ok).toBe(true);
    expect(policy({ origin: undefined }).ok).toBe(true);
  });

  it.each(['evil.example:4173', '127.0.0.1:1', 'localhost', '[::1]:4173', '', '127.0.0.1:4173,evil.example'])('rejects untrusted or malformed Host %s', host => {
    expect(policy({ host }).ok).toBe(false);
  });

  it.each(['https://evil.example', 'http://localhost:4173', 'https://127.0.0.1:4173', 'null',
    'http://127.0.0.1:4173/path', 'http://user@127.0.0.1:4173', 'http://127.0.0.1:4174', '',
  ])('rejects cross or malformed Origin %s even with token', origin => {
    expect(policy({ origin, stateChanging: true, providedToken: 'a'.repeat(64) }).ok).toBe(false);
  });

  it('rejects browser cross-site and same-site cross-origin metadata', () => {
    expect(policy({ fetchSite: 'cross-site', origin: undefined }).ok).toBe(false);
    expect(policy({ fetchSite: 'same-site', origin: undefined }).ok).toBe(false);
    expect(policy({ fetchSite: 'same-origin' }).ok).toBe(true);
  });

  it('accepts only exact nonempty tokens for state-changing requests', () => {
    for (const providedToken of [undefined, '', 'b'.repeat(64), 'a'.repeat(63), 'a'.repeat(65)]) {
      expect(policy({ stateChanging: true, providedToken }).ok).toBe(false);
    }
    expect(policy({ stateChanging: true, expectedToken: '', providedToken: '' }).ok).toBe(false);
    expect(policy({ stateChanging: true, providedToken: 'a'.repeat(64) }).ok).toBe(true);
  });

  it('uses nonce-only scripts, frame protections and no-store', () => {
    const headers = dashboardSecurityHeaders('nonce-test');
    expect(headers['Content-Security-Policy']).toContain("script-src 'nonce-nonce-test'");
    expect(headers['Content-Security-Policy']).not.toContain("script-src 'unsafe-inline'");
    expect(headers['Content-Security-Policy']).toContain("frame-ancestors 'none'");
    expect(headers['Referrer-Policy']).toBe('no-referrer');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
    expect(headers['Cross-Origin-Resource-Policy']).toBe('same-origin');
    expect(headers['Cache-Control']).toBe('no-store');
    expect(dashboardSecurityHeaders()['Content-Security-Policy']).toContain("script-src 'none'");
  });
});

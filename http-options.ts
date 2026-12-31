// Strictly validate optional redirect and range fields without ever echoing user data.
export function requestRedirect(value: unknown): RequestRedirect {
  if (value === undefined || value === 'follow') return 'follow';
  if (value === 'manual') return 'manual';
  throw new Error('http:request redirect must be follow or manual');
}
export function statusRange(expected: unknown, minValue: unknown, maxValue: unknown): [number, number] {
  let min: number, max: number;
  if (minValue !== undefined || maxValue !== undefined || expected === undefined) {
    min = Number(minValue ?? 200); max = Number(maxValue ?? 299);
  } else {
    const parts = typeof expected === 'string' ? expected.match(/^\s*(\d{3})\s*-\s*(\d{3})\s*$/) : null;
    if (!parts) throw new Error('status:range expected must be a range such as 401-403');
    min = Number(parts[1]); max = Number(parts[2]);
  }
  if (!Number.isInteger(min) || !Number.isInteger(max) || min < 100 || max > 599 || min > max)
    throw new Error('status:range invalid status bounds');
  return [min, max];
}
// Do not persist tokens in redirects (path segments, query and fragments may contain credentials).
// Location remains available in the in-memory response for exact assertions.
export function safeLocationEvidence(value: string): string {
  // Location may include an opaque login token in any path component, even
  // one consisting only of letters. Never guess whether it is confidential.
  // Preserve header presence; exact values are available to in-memory assertions.
  return value ? '[REDACTED]' : '';
}

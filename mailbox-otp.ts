/** Optional, read-only local test-inbox adapter. Never return inbox contents to evidence. */
import { Worker } from 'node:worker_threads';

export interface MailboxServiceConfig {
  provider: 'test-inbox';
  apiUrl: string;
  /** Environment variable name, never an inline token. */
  tokenSecret?: string;
  timeoutMs?: number;
  maxAgeMs?: number;
}

const INVALID_CONFIG = 'mailbox:otp requires an explicit test-inbox profile with a loopback API URL';
const MAX_RESPONSE = 128 * 1024;
const MAX_TEXT = 8192;

function integer(value: unknown, min: number, max: number, fallback: number): number {
  const n = value ?? fallback;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < min || n > max) throw new Error('mailbox:otp invalid timeout or message age');
  return n;
}

function endpoint(config?: MailboxServiceConfig): URL {
  if (config?.provider !== 'test-inbox' || typeof config.apiUrl !== 'string') throw new Error(INVALID_CONFIG);
  // Exact literal IPs only: no userinfo, query tokens, redirects, or DNS resolution.
  let url: URL;
  try { url = new URL(config.apiUrl); } catch { throw new Error(INVALID_CONFIG); }
  if (!/^https?:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(config.apiUrl) ||
      !['http:', 'https:'].includes(url.protocol) || !['127.0.0.1','[::1]'].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash) throw new Error(INVALID_CONFIG);
  return url;
}

async function bodyJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('mailbox:otp invalid response');
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > MAX_RESPONSE) throw new Error('mailbox:otp inbox response exceeds limit');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    await reader.cancel().catch(() => {});
  }
}

// User-supplied regex runs in a worker so even pathological regex input is bounded.
async function matchCode(pattern: string, text: string, timeout: number): Promise<string | null> {
  if (timeout <= 0) return null;
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      "const {parentPort,workerData}=require('node:worker_threads'); try {const m=new RegExp(workerData.pattern).exec(workerData.text); parentPort.postMessage({code:m ? m[1] : null})} catch {parentPort.postMessage({invalid:true})}",
      { eval: true, workerData: { pattern, text } },
    );
    let finished = false;
    const timer = setTimeout(() => settle(undefined, 'mailbox:otp regex timed out'), Math.min(timeout, 500));
    function settle(code?: string | null, error?: string) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      worker.terminate().catch(() => {});
      if (error) reject(new Error(error)); else resolve(code ?? null);
    }
    worker.once('message', (message: { code?: string; invalid?: boolean }) => {
      if (message.invalid) return settle(undefined,'mailbox:otp invalid regex');
      if (message.code == null) return settle(null);
      if (typeof message.code !== 'string' || !/^\d{4,12}$/.test(message.code)) return settle(undefined,'mailbox:otp regex must capture a 4–12 digit code');
      settle(message.code);
    });
    worker.once('error', () => settle(undefined,'mailbox:otp regex failed'));
    worker.once('exit', () => settle(undefined,'mailbox:otp regex failed'));
  });
}

export async function waitForMailboxOtp(config: MailboxServiceConfig | undefined, node: Record<string, unknown>,
    remember: (secret: string) => void, readEnv: (key: string) => string | undefined = k => process.env[k]): Promise<string> {
  const url = endpoint(config);
  const timeout = integer(node.timeoutMs ?? config?.timeoutMs, 100, 120_000, 30_000);
  const maxAge = integer(config?.maxAgeMs, 100, 600_000, 120_000);
  const to = node.to, subject = node.subject, pattern = node.pattern;
  if (typeof to !== 'string' || !to.trim() || to.length > 320 ||
      typeof subject !== 'string' || !subject.trim() || subject.length > 256 ||
      typeof pattern !== 'string' || !pattern || pattern.length > 256) {
    throw new Error('mailbox:otp requires recipient, subject and capture regex');
  }
  try { new RegExp(pattern); } catch { throw new Error('mailbox:otp invalid regex'); }
  const headers: Record<string,string> = { accept: 'application/json' };
  if (config?.tokenSecret !== undefined) {
    if (typeof config.tokenSecret !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(config.tokenSecret)) throw new Error('mailbox:otp invalid token secret name');
    const token = readEnv(config.tokenSecret);
    if (!token || /[\r\n]/.test(token)) throw new Error('mailbox:otp token secret unavailable');
    remember(token);
    headers.authorization = 'Bearer ' + token;
  }
  const start = Date.now(), end = start + timeout;
  while (Date.now() < end) {
    let data: unknown;
    const signal = AbortSignal.timeout(Math.max(1,end-Date.now()));
    try {
      const response = await fetch(url, { headers, redirect: 'error', signal });
      if (!response.ok) throw new Error();
      data = await bodyJson(response);
    } catch {
      // A poll started near the deadline may abort before the response arrives.
      // Treat deadline expiry consistently, while keeping other failures redacted.
      if (signal.aborted || Date.now() >= end) break;
      throw new Error('mailbox:otp inbox request failed or exceeded limits');
    }
    if (Date.now() >= end) break;
    if (!data || typeof data !== 'object' || !Array.isArray((data as {messages?:unknown}).messages)) throw new Error('mailbox:otp invalid inbox response');
    const messages = (data as {messages: unknown[]}).messages;
    if (messages.length > 100) throw new Error('mailbox:otp too many inbox messages');
    const eligible = messages.filter((msg): msg is {to:string;subject:string;text:string;receivedAt:number} => {
      if (!msg || typeof msg !== 'object') return false;
      const m = msg as Record<string,unknown>;
      return typeof m.to === 'string' && m.to.toLowerCase() === to.toLowerCase() &&
        typeof m.subject === 'string' && m.subject.toLowerCase().includes(subject.toLowerCase()) &&
        typeof m.text === 'string' && m.text.length <= MAX_TEXT && typeof m.receivedAt === 'number' &&
        Number.isFinite(m.receivedAt) && m.receivedAt >= start-maxAge && m.receivedAt <= Date.now()+5000;
    }).sort((a,b) => b.receivedAt-a.receivedAt);
    if (eligible.length) {
      // Use only the newest correlated email, never fall back to an older code.
      const code = await matchCode(pattern,eligible[0].text,end-Date.now());
      if (code && Date.now() < end) { remember(code); return code; }
    }
    await new Promise(r => setTimeout(r,Math.max(0,Math.min(200,end-Date.now()))));
  }
  throw new Error('mailbox:otp timed out waiting for a matching code');
}

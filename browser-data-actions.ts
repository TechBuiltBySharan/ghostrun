import type { Page, Download } from 'playwright';

export function stepTimeout(value: unknown, action: string): number {
  const timeout = Number(value ?? 10000);
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 30000)
    throw new Error(action + ': timeoutMs must be an integer between 1 and 30000');
  return timeout;
}

export async function bounded<T>(task: Promise<T>, timeout: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([task, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeout);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

const LIMIT = 4 * 1024 * 1024;

export async function captureDownload(page: Page, selector: string, timeout: number): Promise<Buffer> {
  if (!selector) throw new Error('capture:download requires selector');
  // Browser automation code, not user-provided page scripts. The hook is active
  // only around the requested click and captures CSV Blobs even without an anchor.
  const key = '__ghostrunCsvCapture_' + Math.random().toString(36).slice(2);
  const deadline = Date.now() + timeout;
  let download: Download | undefined;
  const onDownload = (file: Download) => { download ??= file; };
  page.on('download', onDownload);
  try {
    await bounded(page.evaluate(({key, max}) => {
      const root = window as unknown as Record<string, any>;
      const original = URL.createObjectURL;
      const state = { original, encoded: undefined as string | undefined, tooLarge: false };
      root[key] = state;
      URL.createObjectURL = function(object) {
        if (object instanceof Blob && /csv|text\/plain|octet-stream|spreadsheetml/i.test(object.type || 'text/plain')) {
          if (object.size > max) state.tooLarge = true;
          else if (state.encoded === undefined) void object.arrayBuffer().then(buffer => {
            const bytes = new Uint8Array(buffer);
            let raw = '';
            for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
            state.encoded ??= btoa(raw);
          }, () => {});
        }
        return original.call(URL, object);
      };
    }, {key, max:LIMIT}), timeout, 'capture:download setup timed out');
    await page.click(selector, {timeout: Math.max(1, deadline-Date.now())});
    while (Date.now() < deadline) {
      if (download) {
        const read = (async () => {
          const stream = await download!.createReadStream();
          if (!stream) throw new Error('capture:download failed: no download stream');
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of stream) {
            const buffer = Buffer.from(chunk);
            size += buffer.length;
            if (size > LIMIT) { stream.destroy(); throw new Error('capture:download exceeds 4 MiB'); }
            chunks.push(buffer);
          }
          return Buffer.concat(chunks);
        })();
        return await bounded(read, Math.max(1, deadline-Date.now()), 'capture:download payload timed out');
      }
      const captured = await bounded(page.evaluate(key => {
        const data = (window as unknown as Record<string, any>)[key];
        return data && {encoded:data.encoded, tooLarge:data.tooLarge};
      }, key), Math.max(1, deadline-Date.now()), 'capture:download payload timed out').catch(error => {
        // Navigation can destroy the hook as an actual download starts.
        if (download) return undefined;
        throw error;
      });
      if (captured?.tooLarge) throw new Error('capture:download exceeds 4 MiB');
      if (typeof captured?.encoded === 'string') return Buffer.from(captured.encoded, 'base64');
      await new Promise(resolve => setTimeout(resolve, Math.min(50, Math.max(0, deadline-Date.now()))));
    }
    throw new Error('capture:download timed out waiting for a payload');
  } finally {
    page.off('download', onDownload);
    await bounded(page.evaluate(key => {
      const root = window as unknown as Record<string, any>;
      const state = root[key];
      if (state) { URL.createObjectURL = state.original; delete root[key]; }
    }, key), 1000, 'capture cleanup timed out').catch(() => {});
  }
}

// RFC 4180-style CSV: quoted fields, escaped double quotes, CRLF/LF, BOM,
// trailing empty cells and embedded newlines. No field value ever enters errors.
export function parseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, '');
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false, closed = false;
  const field = () => { row.push(cell); cell = ''; closed = false; };
  const line = () => { field(); rows.push(row); row = []; };
  for (let i=0; i<text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i+1] === '"') {cell += '"'; i++;}
        else { quoted = false; closed = true; }
      } else cell += char;
    } else if (char === ',') field();
    else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[i+1] === '\n') i++;
      line();
    } else if (char === '"' && cell === '' && !closed) quoted = true;
    else if (closed || char === '"') throw new Error('assert:csv malformed CSV (masked)');
    else cell += char;
  }
  if (quoted) throw new Error('assert:csv malformed CSV (unterminated quote)');
  if (cell !== '' || row.length > 0 || closed) line();
  return rows;
}

export function assertCsv(payload: string | Buffer | undefined, headers: unknown, rows: unknown): void {
  if (payload === undefined) throw new Error('assert:csv no captured download payload');
  if (Buffer.isBuffer(payload) && payload.subarray(0, 4).equals(Buffer.from([80, 75, 3, 4]))) throw new Error('assert:csv download is ZIP/XLSX, not CSV');
  if (!Array.isArray(headers) || !headers.length || !headers.every(c => typeof c === 'string') ||
      !Array.isArray(rows) || !rows.every(r => Array.isArray(r) && r.length === headers.length && r.every(c => typeof c === 'string'))) {
    throw new Error('assert:csv requires string headers and rows matching header width');
  }
  const actual = parseCsv(typeof payload === 'string' ? payload : payload.toString('utf8'));
  const expected = [headers, ...rows] as string[][];
  if (actual.length !== expected.length) throw new Error('assert:csv row count mismatch: expected '+(expected.length-1)+', got '+Math.max(0,actual.length-1));
  for (let r=0;r<expected.length;r++) {
    if (actual[r].length !== expected[r].length) throw new Error('assert:csv column count mismatch at row '+r+' (0=header)');
    for (let c=0;c<expected[r].length;c++) {
      const a=actual[r][c], e=expected[r][c];
      if (a!==e) {
        let i=0;
        while(i<Math.min(a.length,e.length)&&a[i]===e[i]) i++;
        throw new Error('assert:csv masked values differ at row '+r+', column '+c+', character index '+i+' (zero-based; values redacted)');
      }
    }
  }
}

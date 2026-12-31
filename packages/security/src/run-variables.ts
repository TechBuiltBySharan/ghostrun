// Runtime variables and evidence safety. Never replace the actual value being
// passed to a browser/API; redaction applies only to persisted/displayed evidence.
export type Variables = Record<string, string>;

export class UnresolvedVariableError extends Error {
  constructor(name: string) {
    super('Unresolved variable: ' + name);
    this.name = 'UnresolvedVariableError';
  }
}

export function parseVariableArguments(argv: string[]): Variables {
  const out: Variables = Object.create(null);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] !== '--var' || argv[i + 1] === undefined) continue;
    const arg = argv[++i];
    const eq = arg.indexOf('=');
    if (eq > 0) out[arg.slice(0, eq)] = arg.slice(eq + 1);
  }
  return out;
}

export function parseEnvVariables(text: string): Variables {
  const out: Variables = Object.create(null);
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) {
      const key = trimmed.slice(0, eq).trim();
      if (/^\w+$/.test(key) && !Object.hasOwn(out, key)) out[key] = trimmed.slice(eq + 1).trim();
    }
  }
  return out;
}

export function mergeRunVariables(...sources: Array<Record<string, string | undefined> | undefined>): Variables {
  const out: Variables = Object.create(null);
  for (const source of sources) {
    for (const [key, val] of Object.entries(source || {})) {
      if (typeof val === 'string') out[key] = val;
    }
  }
  return out;
}

export function interpolateVariables(value: string, vars: Variables): string {
  const replace = (text: string, active: Set<string>): string => text.replace(/\{\{([^{}\r\n]*)\}\}/g, (_, rawName: string) => {
    const name = rawName.trim();
    if (!/^[A-Za-z0-9_.-]+$/.test(name)) throw new UnresolvedVariableError('<invalid placeholder>');
    if (!Object.hasOwn(vars, name) || vars[name] === undefined || active.has(name) || active.size >= 32) throw new UnresolvedVariableError(name);
    return replace(vars[name], new Set([...active, name]));
  });
  return replace(value, new Set());
}

export function interpolateDeep(value: unknown, vars: Variables): unknown {
  if (typeof value === 'string') return interpolateVariables(value, vars);
  if (Array.isArray(value)) return value.map(item => interpolateDeep(item, vars));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, val]) => [interpolateVariables(key, vars), interpolateDeep(val, vars)]));
  }
  return value;
}

export function isSensitiveVariable(name: string): boolean {
  return /password|passwd|(?:^|[_-])pwd(?:$|[_-])|(?:^|[_-])pass(?:$|[_-])|secret|token|api[_-]?key|private[_-]?key|access[_-]?key|credential|authorization|bearer|cookie|(?:^|[_-])otp(?:$|[_-])|testotp|otpcode|magiclink|email|(?:database|postgres|mysql|db)[_-]?url|connection[_-]?string/i.test(name);
}

export class VariableRedactor {
  private readonly secrets = new Set<string>();
  remember(value: unknown): void {
    if (typeof value === 'string' && value) this.secrets.add(value);
  }
  rememberVariables(variables: Variables, minLength = 1): void {
    for (const [key, value] of Object.entries(variables)) if (value.length >= minLength && (isSensitiveVariable(key) || /[a-z][a-z0-9+.-]*:\/\/[^\s/@]+:[^\s/@]+@|-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----|eyJ[a-zA-Z0-9_-]*\.eyJ[a-zA-Z0-9_-]*\.[a-zA-Z0-9_-]+/i.test(value))) this.remember(value);
  }
  rememberReferences(value: unknown, variables: Variables): void {
    const visited = new Set<string>();
    const visit = (item: unknown) => {
      if (typeof item === 'string') {
        for (const match of item.matchAll(/\{\{([A-Za-z0-9_.-]+)\}\}/g)) {
          const name = match[1];
          if (!Object.hasOwn(variables,name) || visited.has(name)) continue;
          visited.add(name);
          if (isSensitiveVariable(name)) {
            this.remember(variables[name]);
            try { this.remember(interpolateVariables(match[0],variables)); } catch { /* step will fail before use */ }
          }
          visit(variables[name]);
        }
      } else if (Array.isArray(item)) for (const element of item) visit(element);
      else if (item && typeof item === 'object') for (const [key,val] of Object.entries(item)) { visit(key); visit(val); }
    };
    visit(value);
  }
  // Capture newly extracted secret values even before response evidence is written.
  rememberSensitiveFields(value: unknown): void {
    if (Array.isArray(value)) { for (const entry of value) this.rememberSensitiveFields(entry); return; }
    if (!value || typeof value !== 'object') return;
    for (const [key, val] of Object.entries(value)) {
      if (isSensitiveVariable(key)) this.remember(val);
      this.rememberSensitiveFields(val);
    }
  }
  // Memory-only values used by trusted screenshot redaction. Never log or persist.
  screenshotSecrets(): string[] { return [...this.secrets]; }
  mask(value: string): string {
    const variants = new Set<string>();
    for (const secret of this.secrets) {
      variants.add(secret);
      variants.add(JSON.stringify(secret).slice(1, -1));
      try { variants.add(encodeURIComponent(secret)); } catch { /* malformed unicode */ }
    }
    // One pass avoids re-redacting the replacement marker itself.
    const escaped = [...variants].filter(Boolean).sort((a, b) => b.length - a.length).map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return escaped.length ? value.replace(new RegExp(escaped.join('|'), 'g'), '[REDACTED]') : value;
  }
}

// Secret-bearing pages can echo credentials into arbitrary DOM, images or
// canvas. A selector mask can't guarantee safety; omit visual evidence for
// the whole run rather than writing a possibly unredactable file.
export function graphNeedsPrivateEvidence(nodes: Array<Record<string, unknown>>, vars: Variables = {}): boolean {
  const redactor = new VariableRedactor();
  redactor.rememberVariables(vars,4);
  redactor.rememberReferences(nodes,vars);
  const inspect = (value: unknown): boolean => {
    if (typeof value === 'string') {
      return [...value.matchAll(/\{\{([A-Za-z0-9_.-]+)\}\}/g)].some(match => {
        if (isSensitiveVariable(match[1])) return true;
        if (!Object.hasOwn(vars, match[1])) return false;
        const raw = vars[match[1]];
        return redactor.mask(raw) !== raw || [...raw.matchAll(/\{\{([A-Za-z0-9_.-]+)\}\}/g)].some(inner => isSensitiveVariable(inner[1]));
      }) ||
        /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(value) ||
        /eyJ[a-zA-Z0-9_-]*\.eyJ[a-zA-Z0-9_-]*\.[a-zA-Z0-9_-]+/.test(value) ||
        (value.startsWith('$.') && isSensitiveVariable(value));
    }
    if (Array.isArray(value)) return value.some(inspect);
    if (value && typeof value === 'object') return Object.entries(value).some(([key, val]) => isSensitiveVariable(key) || inspect(val));
    return false;
  };
  return nodes.some(node =>
    inspect(node) ||
    ['extract','extract:json','mailbox:otp','email:wait','email:extract-link','email:extract-otp','email:click-link','webhook:wait','db:query'].includes(String(node.action)) ||
    (node.action === 'http:request' && !!node.extract) ||
    isSensitiveVariable(String(node.variable || '')) ||
    (['fill', 'type'].includes(String(node.action)) && isSensitiveVariable(String(node.label || '') + ' ' + String(node.selector || '')))
  );
}

// Custom eval assertions may include two email operands. Preserve only a
// character index before evidence redaction; never disclose either operand.
export function safeEmailDifference(message: string): string {
  if (!/assert|expected|comparison|mismatch/i.test(message)) return '';
  const values = [...message.matchAll(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g)].map(m => m[0]);
  if (values.length !== 2 || values[0] === values[1]) return '';
  const [a, b] = values;
  let i = 0;
  while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
  return ' (masked email operands differ at character index ' + i + ', zero-based)';
}

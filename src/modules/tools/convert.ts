/** Small converters for everyday values. All of it happens here: nothing is sent anywhere. */

const utf8 = new TextEncoder();

/** Text as Base64, and back. Reads the web-safe form too. */
export function toBase64(text: string, webSafe = false): string {
  let bin = '';
  for (const b of utf8.encode(text)) bin += String.fromCharCode(b);
  const out = btoa(bin);
  return webSafe ? out.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : out;
}

export function fromBase64(text: string): string {
  const clean = text.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  if (!/^[A-Za-z0-9+/]*$/.test(clean) || clean.length % 4 === 1) throw new Error('This is not Base64.');
  const bytes = Uint8Array.from(atob(clean), (c) => c.charCodeAt(0));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`This is Base64 of ${bytes.length} bytes that are not text.`);
  }
}

export function fromUrl(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, ' '));
  } catch {
    throw new Error('A % in this text is not followed by a valid code.');
  }
}

/**
 * JSON laid out again, or on one line. Token by token, so long numbers and repeated keys stay
 * exactly as they are.
 */
export function layoutJson(text: string, indent: number): string {
  JSON.parse(text); // says what is wrong with it
  const pad = (n: number): string => (indent ? `\n${' '.repeat(indent * n)}` : '');
  let out = '';
  let depth = 0;
  const tokens = text.match(/"(?:\\.|[^"\\])*"|[[\]{},:]|[^\s[\]{},:"]+/g) ?? [];
  tokens.forEach((t, i) => {
    if (t === '{' || t === '[') {
      out += t;
      depth++;
      if (tokens[i + 1] !== '}' && tokens[i + 1] !== ']') out += pad(depth);
    } else if (t === '}' || t === ']') {
      depth--;
      if (tokens[i - 1] !== '{' && tokens[i - 1] !== '[') out += pad(depth);
      out += t;
    } else if (t === ',') out += `,${pad(depth)}`;
    else if (t === ':') out += indent ? ': ' : ':';
    else out += t;
  });
  return out;
}

export interface Fact {
  name: string;
  value: string;
}

/** How far away a moment is: "in 5 minutes", "3 days ago". */
export function distance(ms: number, now: number): string {
  const s = Math.round((ms - now) / 1000);
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [['year', 31_557_600], ['month', 2_629_800], ['day', 86_400], ['hour', 3600], ['minute', 60]];
  const say = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  for (const [unit, size] of steps) if (Math.abs(s) >= size) return say.format(Math.trunc(s / size), unit);
  return say.format(s, 'second');
}

/** A Unix time in seconds, milliseconds, micro- or nanoseconds, or a written date. */
export function readTime(text: string): number {
  const t = text.trim();
  let ms: number;
  if (/^-?\d+(\.\d+)?$/.test(t)) {
    const n = Number(t);
    const size = Math.abs(n);
    ms = size < 1e11 ? n * 1000 : size < 1e14 ? n : size < 1e17 ? n / 1e3 : n / 1e6;
  } else ms = Date.parse(t);
  if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15) throw new Error('Enter a Unix time such as 1767225600, or a date such as 2026-01-31 18:30.');
  return Math.round(ms);
}

export function timeFacts(ms: number, now: number): Fact[] {
  const d = new Date(ms);
  return [
    { name: 'Your time', value: d.toLocaleString('en-GB', { dateStyle: 'full', timeStyle: 'long' }) },
    { name: 'UTC', value: d.toISOString() },
    { name: 'Seconds', value: String(Math.floor(ms / 1000)) },
    { name: 'Milliseconds', value: String(ms) },
    { name: 'From now', value: distance(ms, now) },
  ];
}

export interface Jwt {
  header: string;
  payload: string;
  facts: Fact[];
  expired: boolean;
}

/** What a token says. Its signature is not checked: that needs the key. */
export function readJwt(text: string, now: number): Jwt {
  const parts = text.trim().replace(/^Bearer\s+/i, '').split('.');
  if (parts.length !== 3) throw new Error('A JWT has three parts with dots between them.');
  const part = (i: number, what: string): string => {
    try {
      return layoutJson(fromBase64(parts[i]!), 2);
    } catch {
      throw new Error(`The ${what} of this token cannot be read.`);
    }
  };
  const header = part(0, 'header');
  const payload = part(1, 'content');
  const claims = JSON.parse(payload) as Record<string, unknown> | null;
  const at = (k: string): number | null => (typeof claims?.[k] === 'number' ? claims[k] * 1000 : null);
  const facts: Fact[] = [];
  for (const [k, name] of [['iat', 'Issued'], ['nbf', 'Valid from'], ['exp', 'Expires']] as const) {
    const ms = at(k);
    if (ms !== null && Math.abs(ms) < 8.64e15) facts.push({ name, value: `${new Date(ms).toLocaleString('en-GB')} (${distance(ms, now)})` });
  }
  const exp = at('exp');
  return { header, payload, facts, expired: exp !== null && exp <= now };
}

/** A random UUID (version 4). */
export function uuid(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

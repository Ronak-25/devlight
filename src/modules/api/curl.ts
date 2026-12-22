/**
 * Pasting a curl command (as browsers' "Copy as cURL" gives it) into POSTMAN fills in the
 * request: method, URL, query params, headers, body, basic auth and a few settings.
 */
import type { HttpSendRequest } from '../../types/ipc';
import { kv, paramsFromUrl, syncPathVars, uid, type ApiRequest, type FormField, type KV } from './apiCore';

export const looksLikeCurl = (text: string): boolean => /^\s*curl(\.exe)?\s/i.test(text);

/** Splits a shell command line into words: quotes, backslash escapes, `\`-newline joins. */
export function shellWords(text: string): string[] {
  const words: string[] = [];
  let cur = '';
  let inWord = false;
  let i = 0;
  const s = text.replace(/\\\r?\n/g, ' ').replace(/\^\r?\n/g, ' ');
  while (i < s.length) {
    const c = s[i] as string;
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      cur += s.slice(i + 1, end < 0 ? s.length : end);
      inWord = true;
      i = end < 0 ? s.length : end + 1;
    } else if (c === '$' && s[i + 1] === "'") {
      // $'…': ANSI-C quoting (Chrome uses it when the text has quotes or newlines).
      i += 2;
      while (i < s.length && s[i] !== "'") {
        if (s[i] === '\\' && i + 1 < s.length) {
          const n = s[i + 1] as string;
          const map: Record<string, string> = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"' };
          if (n === 'u' || n === 'x') {
            const len = n === 'u' ? 4 : 2;
            const hex = s.slice(i + 2, i + 2 + len);
            if (/^[0-9a-f]+$/i.test(hex) && hex.length === len) {
              cur += String.fromCharCode(parseInt(hex, 16));
              i += 2 + len;
              continue;
            }
          }
          cur += map[n] ?? n;
          i += 2;
        } else {
          cur += s[i];
          i++;
        }
      }
      inWord = true;
      i++;
    } else if (c === '"') {
      i++;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\' && i + 1 < s.length && '"\\$`'.includes(s[i + 1] as string)) {
          cur += s[i + 1];
          i += 2;
        } else {
          cur += s[i];
          i++;
        }
      }
      inWord = true;
      i++;
    } else if (c === '\\' && i + 1 < s.length) {
      cur += s[i + 1];
      inWord = true;
      i += 2;
    } else if (/\s/.test(c)) {
      if (inWord) words.push(cur);
      cur = '';
      inWord = false;
      i++;
    } else {
      cur += c;
      inWord = true;
      i++;
    }
  }
  if (inWord) words.push(cur);
  return words;
}

// Options that take a value we do not use: skip the value with them.
const SKIP_WITH_VALUE = new Set([
  '-o', '--output', '-x', '--proxy', '-U', '--proxy-user', '-w', '--write-out', '-c', '--cookie-jar',
  '--connect-timeout', '--retry', '--retry-delay', '--retry-max-time', '-r', '--range', '-T', '--upload-file',
  '--cacert', '--capath', '--cert', '-E', '--key', '--resolve', '--interface', '-z', '--time-cond',
  '--limit-rate', '-Y', '--speed-limit', '-y', '--speed-time', '--max-redirs', '-K', '--config', '--trace',
  '--trace-ascii', '--stderr', '-D', '--dump-header', '--unix-socket', '--oauth2-bearer',
]);

interface Parsed {
  method?: string;
  url: string;
  headers: [string, string][];
  data: string[];
  urlencoded: string[];
  form: string[];
  get: boolean;
  head: boolean;
  user?: string;
  bearer?: string;
  insecure: boolean;
  location: boolean;
  maxTimeS?: number;
}

export function parseCurl(text: string): Parsed | null {
  if (!looksLikeCurl(text)) return null;
  const words = shellWords(text.trim()).slice(1);
  const p: Parsed = { url: '', headers: [], data: [], urlencoded: [], form: [], get: false, head: false, insecure: false, location: false };
  for (let i = 0; i < words.length; i++) {
    let w = words[i] as string;
    let value: string | undefined;
    // --opt=value
    if (w.startsWith('--') && w.includes('=')) {
      value = w.slice(w.indexOf('=') + 1);
      w = w.slice(0, w.indexOf('='));
    }
    // -XPOST / -HName:value (short option glued to its value)
    else if (/^-[XHdFAbeumu]./.test(w) && !w.startsWith('--')) {
      value = w.slice(2);
      w = w.slice(0, 2);
    }
    const next = (): string => value ?? (words[++i] as string | undefined) ?? '';
    switch (w) {
      case '-X':
      case '--request':
        p.method = next().toUpperCase();
        break;
      case '--url':
        p.url = next();
        break;
      case '-H':
      case '--header': {
        const h = next();
        const at = h.indexOf(':');
        if (at > 0) p.headers.push([h.slice(0, at).trim(), h.slice(at + 1).trim()]);
        break;
      }
      case '-A':
      case '--user-agent':
        p.headers.push(['User-Agent', next()]);
        break;
      case '-e':
      case '--referer':
        p.headers.push(['Referer', next()]);
        break;
      case '-b':
      case '--cookie':
        p.headers.push(['Cookie', next()]);
        break;
      case '-d':
      case '--data':
      case '--data-raw':
      case '--data-binary':
      case '--data-ascii':
      case '--json':
        if (w === '--json') {
          p.headers.push(['Content-Type', 'application/json'], ['Accept', 'application/json']);
        }
        p.data.push(next());
        break;
      case '--data-urlencode':
        p.urlencoded.push(next());
        break;
      case '-F':
      case '--form':
      case '--form-string':
        p.form.push(next());
        break;
      case '-G':
      case '--get':
        p.get = true;
        break;
      case '-I':
      case '--head':
        p.head = true;
        break;
      case '-u':
      case '--user':
        p.user = next();
        break;
      case '--oauth2-bearer':
        p.bearer = next();
        break;
      case '-k':
      case '--insecure':
        p.insecure = true;
        break;
      case '-L':
      case '--location':
        p.location = true;
        break;
      case '-m':
      case '--max-time':
      {
        const t = Number(next());
        if (t > 0) p.maxTimeS = t;
        break;
      }
      default:
        // Grouped short switches, e.g. -sSLk.
        if (/^-[a-zA-Z]{2,}$/.test(w) && value === undefined) {
          for (const f of w.slice(1)) {
            if (f === 'k') p.insecure = true;
            else if (f === 'L') p.location = true;
            else if (f === 'G') p.get = true;
            else if (f === 'I') p.head = true;
          }
        } else if (SKIP_WITH_VALUE.has(w)) {
          if (value === undefined) i++;
        } else if (!w.startsWith('-') && !p.url) {
          p.url = w;
        }
    }
  }
  return p.url ? p : null;
}

const header = (p: Parsed, name: string): string | undefined =>
  p.headers.find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];

/** The request a curl command describes, keeping `base`'s id, name and other settings. */
export function requestFromCurl(text: string, base: ApiRequest): ApiRequest | null {
  const p = parseCurl(text);
  if (!p) return null;
  let url = p.url;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url) && !url.startsWith('{{')) url = `http://${url}`;

  const body: ApiRequest['body'] = { mode: 'none', json: '', raw: '', rawType: 'text', form: [], urlencoded: [] };
  const data = p.data.join('&');
  if (p.get) {
    // -G: the data goes into the query string.
    const extra = [...p.data, ...p.urlencoded].filter(Boolean).join('&');
    if (extra) url += (url.includes('?') ? '&' : '?') + extra;
  } else if (p.form.length) {
    body.mode = 'form-data';
    body.form = p.form.map<FormField>((f) => {
      const at = f.indexOf('=');
      const key = at < 0 ? f : f.slice(0, at);
      const value = at < 0 ? '' : f.slice(at + 1);
      const file = value.startsWith('@');
      return { id: uid(), key, value: file ? value.slice(1).replace(/;type=.*$/, '') : value, enabled: true, type: file ? 'file' : 'text' };
    });
  } else if (p.urlencoded.length && !p.data.length) {
    body.mode = 'urlencoded';
    body.urlencoded = p.urlencoded.map<KV>((f) => {
      const at = f.indexOf('=');
      return at < 0 ? kv(f, '') : kv(f.slice(0, at), f.slice(at + 1));
    });
  } else if (data || p.urlencoded.length) {
    const all = [data, ...p.urlencoded].filter(Boolean).join('&');
    const type = header(p, 'Content-Type') ?? '';
    const trimmed = all.trim();
    if (/json/i.test(type) || (!type && /^[[{]/.test(trimmed))) {
      body.mode = 'json';
      try {
        body.json = JSON.stringify(JSON.parse(trimmed), null, 2);
      } catch {
        body.json = all;
      }
    } else if (/x-www-form-urlencoded/i.test(type) || (!type && /^[^=&\s]+=/.test(trimmed))) {
      body.mode = 'urlencoded';
      body.urlencoded = all.split('&').filter(Boolean).map((pair) => {
        const at = pair.indexOf('=');
        const dec = (s: string): string => {
          try {
            return decodeURIComponent(s.replace(/\+/g, ' '));
          } catch {
            return s;
          }
        };
        return at < 0 ? kv(dec(pair), '') : kv(dec(pair.slice(0, at)), dec(pair.slice(at + 1)));
      });
    } else {
      body.mode = 'raw';
      body.raw = all;
      body.rawType = /xml/i.test(type) ? 'xml' : /html/i.test(type) ? 'html' : 'text';
    }
  }

  const hasBody = body.mode !== 'none';
  const method = p.method ?? (p.head ? 'HEAD' : hasBody ? 'POST' : 'GET');

  // Content-Type comes from the body mode in POSTMAN, except for raw bodies where it is kept.
  const headers = p.headers
    .filter(([k]) => !(hasBody && body.mode !== 'raw' && k.toLowerCase() === 'content-type'))
    .map(([k, v]) => kv(k, v));

  const auth = { ...base.auth };
  if (p.user !== undefined) {
    const at = p.user.indexOf(':');
    Object.assign(auth, { type: 'basic', username: at < 0 ? p.user : p.user.slice(0, at), password: at < 0 ? '' : p.user.slice(at + 1) });
  } else if (p.bearer !== undefined) {
    Object.assign(auth, { type: 'bearer', token: p.bearer });
  } else {
    auth.type = 'none';
  }

  return {
    ...base,
    method,
    url,
    params: paramsFromUrl(url, []),
    pathVars: syncPathVars(url, []),
    headers,
    body,
    auth,
    settings: {
      ...base.settings,
      ...(p.insecure ? { verifyTls: false } : {}),
      ...(p.location ? { followRedirects: true } : {}),
      ...(p.maxTimeS ? { timeoutMs: Math.round(p.maxTimeS * 1000) } : {}),
    },
  };
}

const shellQuote = (s: string): string => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/** A curl command for a prepared request (Copy as cURL): one option per line. */
export function toCurl(r: Omit<HttpSendRequest, 'id'>): string {
  const parts: string[] = [`curl${r.method === 'GET' ? '' : ` -X ${r.method}`} ${shellQuote(r.url)}`];
  for (const [k, v] of r.headers) parts.push(`-H ${shellQuote(`${k}: ${v}`)}`);
  if (r.body.kind === 'text') parts.push(`--data-raw ${shellQuote(r.body.text)}`);
  if (r.body.kind === 'multipart') {
    for (const p of r.body.parts) parts.push(`-F ${shellQuote(`${p.name}=${p.file !== undefined ? `@${p.file}` : p.value}`)}`);
  }
  if (!r.verifyTls) parts.push('-k');
  if (r.followRedirects) parts.push('-L');
  if (r.timeoutMs > 0) parts.push(`-m ${Math.ceil(r.timeoutMs / 1000)}`);
  return parts.join(' \\\n  ');
}

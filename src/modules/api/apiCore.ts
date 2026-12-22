/**
 * API testing tool: the data model and the pure logic that turns a request as edited into the
 * request Rust sends (variables, query and path parameters, auth, body). No React, no IPC.
 */
import type { HttpSendRequest } from '../../types/ipc';

export const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;

/** One row of a key/value table (params, headers, url-encoded body, environment variables). */
export interface KV {
  id: string;
  key: string;
  value: string;
  enabled: boolean;
}

/** A form-data row: text, or a file whose `value` is its path. */
export interface FormField extends KV {
  type: 'text' | 'file';
}

export type BodyMode = 'none' | 'json' | 'raw' | 'form-data' | 'urlencoded';
export type RawType = 'text' | 'json' | 'xml' | 'html' | 'javascript';
export type AuthType = 'none' | 'bearer' | 'basic' | 'apikey';

export interface Auth {
  type: AuthType;
  token: string;
  username: string;
  password: string;
  /** API key: name, value and where it goes. */
  key: string;
  value: string;
  addTo: 'header' | 'query';
}

export interface ApiRequest {
  id: string;
  name: string;
  method: string;
  /** As typed, including the query string (kept in step with `params`). */
  url: string;
  params: KV[];
  /** Values for `:name` segments of the URL path. */
  pathVars: KV[];
  headers: KV[];
  body: { mode: BodyMode; json: string; raw: string; rawType: RawType; form: FormField[]; urlencoded: KV[] };
  auth: Auth;
  settings: { timeoutMs: number; followRedirects: boolean; verifyTls: boolean };
}

export interface Collection {
  id: string;
  name: string;
  requests: ApiRequest[];
}

export interface Environment {
  id: string;
  name: string;
  vars: KV[];
}

export interface HistoryEntry {
  id: string;
  at: number;
  request: ApiRequest;
  status?: number;
  timeMs?: number;
  error?: string;
}

let counter = 0;
export const uid = (): string => `${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const kv = (key = '', value = '', enabled = true): KV => ({ id: uid(), key, value, enabled });

export const DEFAULT_TIMEOUT_MS = 30_000;

export function newRequest(patch: Partial<ApiRequest> = {}): ApiRequest {
  return {
    id: uid(),
    name: 'New Request',
    method: 'GET',
    url: '',
    params: [],
    pathVars: [],
    headers: [],
    body: { mode: 'none', json: '', raw: '', rawType: 'text', form: [], urlencoded: [] },
    auth: { type: 'none', token: '', username: '', password: '', key: 'X-API-Key', value: '', addTo: 'header' },
    settings: { timeoutMs: DEFAULT_TIMEOUT_MS, followRedirects: true, verifyTls: true },
    ...patch,
  };
}

/** A copy with fresh ids (for Duplicate and Save As). */
export function cloneRequest(r: ApiRequest, patch: Partial<ApiRequest> = {}): ApiRequest {
  const copy = JSON.parse(JSON.stringify(r)) as ApiRequest;
  return { ...copy, id: uid(), ...patch };
}

/** Fills in fields missing from older or hand-edited saved data. */
export function normalizeRequest(raw: unknown): ApiRequest | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Partial<ApiRequest>;
  const base = newRequest();
  const rows = (v: unknown): KV[] =>
    Array.isArray(v)
      ? v
          .filter((x): x is KV => typeof x === 'object' && x !== null)
          .map((x) => ({ id: String(x.id ?? uid()), key: String(x.key ?? ''), value: String(x.value ?? ''), enabled: x.enabled !== false }))
      : [];
  const body = (typeof r.body === 'object' && r.body) || base.body;
  return {
    ...base,
    id: typeof r.id === 'string' ? r.id : base.id,
    name: typeof r.name === 'string' && r.name.trim() ? r.name : base.name,
    method: typeof r.method === 'string' && r.method ? r.method.toUpperCase() : 'GET',
    url: typeof r.url === 'string' ? r.url : '',
    params: rows(r.params),
    pathVars: rows(r.pathVars),
    headers: rows(r.headers),
    body: {
      mode: (['none', 'json', 'raw', 'form-data', 'urlencoded'] as const).includes(body.mode) ? body.mode : 'none',
      json: String(body.json ?? ''),
      raw: String(body.raw ?? ''),
      rawType: (['text', 'json', 'xml', 'html', 'javascript'] as const).includes(body.rawType) ? body.rawType : 'text',
      form: rows(body.form).map((f, i) => ({ ...f, type: (body.form?.[i] as FormField | undefined)?.type === 'file' ? 'file' : 'text' })),
      urlencoded: rows(body.urlencoded),
    },
    auth: { ...base.auth, ...(typeof r.auth === 'object' && r.auth ? r.auth : {}) },
    settings: { ...base.settings, ...(typeof r.settings === 'object' && r.settings ? r.settings : {}) },
  };
}

// ---- Variables ---------------------------------------------------------------------------------

const VAR = /\{\{\s*([^{}\s]+)\s*\}\}/g;

/** Replaces `{{name}}` with the variable's value; unknown names stay and are reported. */
export function substitute(text: string, vars: ReadonlyMap<string, string>, unresolved?: Set<string>): string {
  return text.replace(VAR, (whole, name: string) => {
    const v = vars.get(name);
    if (v === undefined) {
      unresolved?.add(name);
      return whole;
    }
    return v;
  });
}

export function varMap(env: Environment | undefined): Map<string, string> {
  const m = new Map<string, string>();
  for (const v of env?.vars ?? []) if (v.enabled && v.key.trim()) m.set(v.key.trim(), v.value);
  return m;
}

// ---- URL, query and path parameters ------------------------------------------------------------

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

/** Splits a URL as typed into its part before `?` and its query pairs (decoded for display). */
export function splitUrl(url: string): { base: string; query: [string, string][]; hash: string } {
  const hashAt = url.indexOf('#');
  const hash = hashAt >= 0 ? url.slice(hashAt) : '';
  const noHash = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const q = noHash.indexOf('?');
  if (q < 0) return { base: noHash, query: [], hash };
  const query = noHash
    .slice(q + 1)
    .split('&')
    .filter((p) => p !== '')
    .map((p): [string, string] => {
      const eq = p.indexOf('=');
      return eq < 0 ? [safeDecode(p), ''] : [safeDecode(p.slice(0, eq)), safeDecode(p.slice(eq + 1))];
    });
  return { base: noHash.slice(0, q), query, hash };
}

/** The URL with its query rebuilt from the enabled params (shown as typed, not encoded). */
export function urlWithParams(url: string, params: readonly KV[]): string {
  const { base, hash } = splitUrl(url);
  const pairs = params.filter((p) => p.enabled && (p.key || p.value)).map((p) => (p.value === '' ? p.key : `${p.key}=${p.value}`));
  return `${base}${pairs.length ? `?${pairs.join('&')}` : ''}${hash}`;
}

/** Params after the URL was edited: the query's pairs, then the rows that were turned off. */
export function paramsFromUrl(url: string, previous: readonly KV[]): KV[] {
  const { query } = splitUrl(url);
  const enabled = previous.filter((p) => p.enabled);
  const rows = query.map(([key, value], i) => {
    const old = enabled[i];
    return old && old.key === key ? { ...old, value } : kv(key, value);
  });
  return [...rows, ...previous.filter((p) => !p.enabled)];
}

/** `:name` segments of the URL's path (not the port). */
export function pathVarNames(url: string): string[] {
  const { base } = splitUrl(url);
  const afterScheme = base.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const slash = afterScheme.indexOf('/');
  if (slash < 0) return [];
  const names: string[] = [];
  for (const seg of afterScheme.slice(slash + 1).split('/')) {
    const m = /^:([A-Za-z_][\w-]*)$/.exec(seg);
    if (m?.[1] && !names.includes(m[1])) names.push(m[1]);
  }
  return names;
}

/** Path variable rows for the URL's current `:names`, keeping values already entered. */
export function syncPathVars(url: string, previous: readonly KV[]): KV[] {
  return pathVarNames(url).map((name) => previous.find((p) => p.key === name) ?? kv(name, ''));
}

/** Percent-encodes what a query or path part may not contain, keeping existing `%XX` escapes. */
export function encodePart(s: string, keep = "!$'()*,;:@/?"): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    if (/[A-Za-z0-9\-._~]/.test(ch) || keep.includes(ch)) out += ch;
    else if (ch === '%' && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) out += ch;
    else {
      const cp = s.codePointAt(i) ?? 0;
      const char = String.fromCodePoint(cp);
      out += encodeURIComponent(char);
      if (cp > 0xffff) i++;
    }
  }
  return out;
}

// ---- Auth --------------------------------------------------------------------------------------

export function base64Utf8(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

// ---- Building the request ----------------------------------------------------------------------

const RAW_CONTENT_TYPE: Record<RawType, string> = {
  text: 'text/plain',
  json: 'application/json',
  xml: 'application/xml',
  html: 'text/html',
  javascript: 'application/javascript',
};

export interface Prepared {
  request: Omit<HttpSendRequest, 'id'>;
  /** `{{names}}` with no value in the active environment. */
  unresolved: string[];
}

/** Turns the request as edited into what Rust sends. Throws with a readable message on bad input. */
export function prepare(r: ApiRequest, vars: ReadonlyMap<string, string>): Prepared {
  const missing = new Set<string>();
  const sub = (s: string): string => substitute(s, vars, missing);

  let { base } = splitUrl(sub(r.url.trim()));
  if (!base) throw new Error('Enter a URL to send the request to.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(base)) base = `http://${base}`;
  if (!/^https?:\/\//i.test(base)) throw new Error('Only http:// and https:// URLs can be requested.');

  // Path variables.
  for (const p of r.pathVars) {
    if (!p.key) continue;
    const value = sub(p.value);
    base = base.replace(new RegExp(`/:${p.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=/|$)`, 'g'), `/${encodePart(value, "!$'()*,;:@")}`);
  }
  base = encodePart(base, "!$'()*,;:@/?#[]&=+");

  const query: [string, string][] = r.params.filter((p) => p.enabled && p.key).map((p) => [sub(p.key), sub(p.value)]);
  const headers: [string, string][] = r.headers.filter((h) => h.enabled && h.key.trim()).map((h) => [sub(h.key).trim(), sub(h.value)]);
  const hasHeader = (name: string): boolean => headers.some(([k]) => k.toLowerCase() === name.toLowerCase());

  const a = r.auth;
  if (a.type === 'bearer' && a.token.trim() && !hasHeader('authorization')) headers.push(['Authorization', `Bearer ${sub(a.token.trim())}`]);
  if (a.type === 'basic' && (a.username || a.password) && !hasHeader('authorization'))
    headers.push(['Authorization', `Basic ${base64Utf8(`${sub(a.username)}:${sub(a.password)}`)}`]);
  if (a.type === 'apikey' && a.key.trim()) {
    if (a.addTo === 'query') query.push([sub(a.key.trim()), sub(a.value)]);
    else if (!hasHeader(a.key.trim())) headers.push([sub(a.key.trim()), sub(a.value)]);
  }

  const qs = query.map(([k, v]) => `${encodePart(k, "!$'()*,;:@/?")}=${encodePart(v, "!$'()*,;:@/?")}`).join('&');
  const url = qs ? `${base}${base.includes('?') ? '&' : '?'}${qs}` : base;

  let body: HttpSendRequest['body'] = { kind: 'none' };
  let contentType: string | null = null;
  const m = r.body.mode;
  if (m === 'json') {
    body = { kind: 'text', text: sub(r.body.json) };
    contentType = 'application/json';
  } else if (m === 'raw') {
    body = { kind: 'text', text: sub(r.body.raw) };
    contentType = RAW_CONTENT_TYPE[r.body.rawType];
  } else if (m === 'urlencoded') {
    const enc = (s: string): string => encodeURIComponent(s).replace(/%20/g, '+');
    body = {
      kind: 'text',
      text: r.body.urlencoded
        .filter((f) => f.enabled && f.key)
        .map((f) => `${enc(sub(f.key))}=${enc(sub(f.value))}`)
        .join('&'),
    };
    contentType = 'application/x-www-form-urlencoded';
  } else if (m === 'form-data') {
    body = {
      kind: 'multipart',
      parts: r.body.form
        .filter((f) => f.enabled && f.key)
        .map((f) => {
          if (f.type !== 'file') return { name: sub(f.key), value: sub(f.value) };
          if (!f.value) throw new Error(`Choose a file for the form field “${f.key}”.`);
          return { name: sub(f.key), value: '', file: f.value };
        }),
    };
    // Rust adds the multipart Content-Type with its boundary.
  }
  if (contentType && !hasHeader('content-type')) headers.push(['Content-Type', contentType]);

  return {
    request: {
      method: r.method.trim().toUpperCase() || 'GET',
      url,
      headers,
      body,
      timeoutMs: Math.max(0, Math.round(r.settings.timeoutMs)),
      followRedirects: r.settings.followRedirects,
      verifyTls: r.settings.verifyTls,
    },
    unresolved: [...missing],
  };
}

// ---- Display helpers ---------------------------------------------------------------------------

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 2 : 1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export function formatMs(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`;
}

/** `ok`, `redirect`, `client` or `server`, for the status colour. */
export function statusClass(status: number): string {
  if (status < 300) return 'ok';
  if (status < 400) return 'redirect';
  if (status < 500) return 'client';
  return 'server';
}

export function headerValue(headers: readonly [string, string][], name: string): string {
  return headers.find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1] ?? '';
}

/** Pretty-printed JSON when the body parses as JSON (up to `limit` characters), else null. */
export function prettyJson(text: string, limit = 5 * 1024 * 1024): string | null {
  const t = text.trim();
  if (!t || t.length > limit || !/^[[{"\d\-tfn]/.test(t)) return null;
  try {
    return JSON.stringify(JSON.parse(t), null, 2);
  } catch {
    return null;
  }
}

/** Methods' colours (Postman-like). */
export function methodClass(method: string): string {
  const m = method.toUpperCase();
  return (METHODS as readonly string[]).includes(m) ? `m-${m.toLowerCase()}` : 'm-other';
}

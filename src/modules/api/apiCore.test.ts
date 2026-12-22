import { describe, expect, it } from 'vitest';
import {
  base64Utf8,
  encodePart,
  formatBytes,
  kv,
  newRequest,
  normalizeRequest,
  paramsFromUrl,
  pathVarNames,
  prepare,
  prettyJson,
  splitUrl,
  statusClass,
  substitute,
  syncPathVars,
  urlWithParams,
  type ApiRequest,
} from './apiCore';

const vars = new Map([
  ['base', 'https://api.example.com'],
  ['token', 'abc123'],
  ['id', '42'],
]);

describe('variables', () => {
  it('replaces {{name}} and reports unknown names', () => {
    const missing = new Set<string>();
    expect(substitute('{{base}}/u/{{ id }}?x={{nope}}', vars, missing)).toBe('https://api.example.com/u/42?x={{nope}}');
    expect([...missing]).toEqual(['nope']);
  });
});

describe('URL and params', () => {
  it('splits and rebuilds the query, keeping turned-off rows', () => {
    expect(splitUrl('http://x/a?q=hello%20world&flag&b=1#top')).toEqual({
      base: 'http://x/a',
      query: [
        ['q', 'hello world'],
        ['flag', ''],
        ['b', '1'],
      ],
      hash: '#top',
    });
    const off = { ...kv('debug', '1'), enabled: false };
    const params = paramsFromUrl('http://x/a?q=1&page=2', [off]);
    expect(params.map((p) => [p.key, p.value, p.enabled])).toEqual([
      ['q', '1', true],
      ['page', '2', true],
      ['debug', '1', false],
    ]);
    expect(urlWithParams('http://x/a?old=1#h', params)).toBe('http://x/a?q=1&page=2#h');
    expect(urlWithParams('http://x/a?old=1', [])).toBe('http://x/a');
  });

  it('finds :path variables, not the port', () => {
    expect(pathVarNames('http://localhost:3000/users/:id/posts/:postId?x=:no')).toEqual(['id', 'postId']);
    const rows = syncPathVars('http://x/users/:id', [kv('id', '7'), kv('gone', '1')]);
    expect(rows.map((r) => [r.key, r.value])).toEqual([['id', '7']]);
  });

  it('encodes what must be encoded and keeps existing escapes', () => {
    expect(encodePart('a b&c=d/é%20ok')).toBe('a%20b%26c%3Dd/%C3%A9%20ok');
  });
});

describe('prepare', () => {
  const base = (patch: Partial<ApiRequest>): ApiRequest => newRequest({ url: '{{base}}/users/:id', ...patch });

  it('builds the URL from variables, path variables and params', () => {
    const r = base({
      method: 'get',
      pathVars: [kv('id', '{{id}}')],
      params: [kv('q', 'a b'), kv('tag', 'x&y'), { ...kv('off', '1'), enabled: false }],
    });
    const p = prepare(r, vars);
    expect(p.request.method).toBe('GET');
    expect(p.request.url).toBe('https://api.example.com/users/42?q=a%20b&tag=x%26y');
    expect(p.unresolved).toEqual([]);
  });

  it('adds http:// when the scheme is missing and refuses other schemes', () => {
    expect(prepare(newRequest({ url: 'localhost:3000/health' }), vars).request.url).toBe('http://localhost:3000/health');
    expect(() => prepare(newRequest({ url: 'ftp://x' }), vars)).toThrow(/http/);
    expect(() => prepare(newRequest({ url: '  ' }), vars)).toThrow(/Enter a URL/);
  });

  it('applies bearer, basic and API key auth without overriding a header set by hand', () => {
    const auth = newRequest().auth;
    let p = prepare(base({ auth: { ...auth, type: 'bearer', token: '{{token}}' } }), vars);
    expect(p.request.headers).toContainEqual(['Authorization', 'Bearer abc123']);
    p = prepare(base({ auth: { ...auth, type: 'basic', username: 'ann', password: 'pässword' } }), vars);
    expect(p.request.headers).toContainEqual(['Authorization', `Basic ${base64Utf8('ann:pässword')}`]);
    p = prepare(base({ auth: { ...auth, type: 'apikey', key: 'X-Key', value: 'k1', addTo: 'header' } }), vars);
    expect(p.request.headers).toContainEqual(['X-Key', 'k1']);
    p = prepare(base({ auth: { ...auth, type: 'apikey', key: 'api_key', value: 'k 1', addTo: 'query' } }), vars);
    expect(p.request.url.endsWith('?api_key=k%201')).toBe(true);
    p = prepare(base({ headers: [kv('authorization', 'Custom x')], auth: { ...auth, type: 'bearer', token: 't' } }), vars);
    expect(p.request.headers).toEqual([['authorization', 'Custom x']]);
  });

  it('builds JSON, raw, url-encoded and form-data bodies with their content types', () => {
    const body = newRequest().body;
    let p = prepare(base({ method: 'POST', body: { ...body, mode: 'json', json: '{"id": {{id}}}' } }), vars);
    expect(p.request.body).toEqual({ kind: 'text', text: '{"id": 42}' });
    expect(p.request.headers).toContainEqual(['Content-Type', 'application/json']);
    p = prepare(base({ body: { ...body, mode: 'raw', raw: '<a/>', rawType: 'xml' } }), vars);
    expect(p.request.headers).toContainEqual(['Content-Type', 'application/xml']);
    p = prepare(base({ body: { ...body, mode: 'urlencoded', urlencoded: [kv('name', 'Ann Lee'), kv('q', 'a&b')] } }), vars);
    expect(p.request.body).toEqual({ kind: 'text', text: 'name=Ann+Lee&q=a%26b' });
    expect(p.request.headers).toContainEqual(['Content-Type', 'application/x-www-form-urlencoded']);
    p = prepare(
      base({ body: { ...body, mode: 'form-data', form: [{ ...kv('title', '{{id}}'), type: 'text' }, { ...kv('file', '/tmp/a.png'), type: 'file' }] } }),
      vars,
    );
    expect(p.request.body).toEqual({
      kind: 'multipart',
      parts: [
        { name: 'title', value: '42' },
        { name: 'file', value: '', file: '/tmp/a.png' },
      ],
    });
    expect(p.request.headers.some(([k]) => k.toLowerCase() === 'content-type')).toBe(false);
    expect(() => prepare(base({ body: { ...body, mode: 'form-data', form: [{ ...kv('f', ''), type: 'file' }] } }), vars)).toThrow(/Choose a file/);
  });

  it('reports unresolved variables', () => {
    expect(prepare(newRequest({ url: 'http://x/{{missing}}' }), vars).unresolved).toEqual(['missing']);
  });
});

describe('helpers', () => {
  it('formats and classifies', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.00 KB');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.00 MB');
    expect([200, 301, 404, 503].map(statusClass)).toEqual(['ok', 'redirect', 'client', 'server']);
    expect(prettyJson('{"a":[1,2]}')).toBe('{\n  "a": [\n    1,\n    2\n  ]\n}');
    expect(prettyJson('<html>')).toBeNull();
  });

  it('normalizes saved requests from older or broken data', () => {
    expect(normalizeRequest(null)).toBeNull();
    const r = normalizeRequest({ name: 'Old', url: 'http://x', method: 'post', headers: [{ key: 'A', value: 1 }] });
    expect(r?.method).toBe('POST');
    expect(r?.headers[0]).toMatchObject({ key: 'A', value: '1', enabled: true });
    expect(r?.body.mode).toBe('none');
    expect(r?.settings.timeoutMs).toBe(30_000);
  });
});

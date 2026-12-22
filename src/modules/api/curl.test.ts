import { describe, expect, it } from 'vitest';
import { newRequest } from './apiCore';
import { looksLikeCurl, requestFromCurl, shellWords, toCurl } from './curl';

const base = newRequest({ name: 'Mine' });
const from = (text: string) => {
  const r = requestFromCurl(text, base);
  if (!r) throw new Error('not parsed');
  return r;
};

describe('curl import', () => {
  it('reads a browser "Copy as cURL" with --url and many headers', () => {
    const r = from(`curl --url 'https://api.example.com/api/user/profile' \\
  -H 'sec-ch-ua-platform: "macOS"' \\
  -H 'Authorization: eyJfake.token.value' \\
  -H 'Timezone: Asia/Calcutta' \\
  -H 'sec-ch-ua: "Chromium";v="158", "Not.A/Brand";v="24"' \\
  -H 'Accept: application/json, text/plain, */*'`);
    expect(r.method).toBe('GET');
    expect(r.url).toBe('https://api.example.com/api/user/profile');
    expect(r.name).toBe('Mine');
    expect(r.id).toBe(base.id);
    expect(r.headers.map((h) => [h.key, h.value])).toEqual([
      ['sec-ch-ua-platform', '"macOS"'],
      ['Authorization', 'eyJfake.token.value'],
      ['Timezone', 'Asia/Calcutta'],
      ['sec-ch-ua', '"Chromium";v="158", "Not.A/Brand";v="24"'],
      ['Accept', 'application/json, text/plain, */*'],
    ]);
    expect(r.body.mode).toBe('none');
  });

  it('takes the URL as a plain argument, with its query params', () => {
    const r = from(`curl "https://x.dev/items?page=2&q=a%20b" -H "X-Id: 7"`);
    expect(r.url).toBe('https://x.dev/items?page=2&q=a%20b');
    expect(r.params.map((p) => [p.key, p.value])).toEqual([
      ['page', '2'],
      ['q', 'a b'],
    ]);
  });

  it('turns data into a POST body: JSON, form fields, raw', () => {
    const json = from(`curl https://x.dev/users -H 'Content-Type: application/json' --data-raw '{"name":"Ada"}'`);
    expect(json.method).toBe('POST');
    expect(json.body.mode).toBe('json');
    expect(JSON.parse(json.body.json)).toEqual({ name: 'Ada' });
    expect(json.headers.some((h) => h.key === 'Content-Type')).toBe(false);

    const form = from(`curl -X PUT https://x.dev/login -d 'user=ada' -d 'pass=a+b%21'`);
    expect(form.method).toBe('PUT');
    expect(form.body.mode).toBe('urlencoded');
    expect(form.body.urlencoded.map((f) => [f.key, f.value])).toEqual([
      ['user', 'ada'],
      ['pass', 'a b!'],
    ]);

    const raw = from(`curl https://x.dev/x -H 'Content-Type: text/xml' -d '<a/>'`);
    expect(raw.body.mode).toBe('raw');
    expect(raw.body.raw).toBe('<a/>');
    expect(raw.body.rawType).toBe('xml');
  });

  it('reads -F, -u, -G, -I, -k, -L, -m and $-quoted strings', () => {
    const f = from(`curl https://x.dev/up -F 'name=Ada' -F 'photo=@/tmp/a.png;type=image/png'`);
    expect(f.body.mode).toBe('form-data');
    expect(f.body.form.map((x) => [x.key, x.value, x.type])).toEqual([
      ['name', 'Ada', 'text'],
      ['photo', '/tmp/a.png', 'file'],
    ]);
    const u = from(`curl -u ada:secret -sSLk -m 5 https://x.dev`);
    expect(u.auth).toMatchObject({ type: 'basic', username: 'ada', password: 'secret' });
    expect(u.settings).toMatchObject({ verifyTls: false, followRedirects: true, timeoutMs: 5000 });
    expect(from(`curl -G https://x.dev/s -d q=1`).url).toBe('https://x.dev/s?q=1');
    expect(from(`curl -I https://x.dev`).method).toBe('HEAD');
    expect(from(`curl https://x.dev -H $'X-Msg: it\\'s'`).headers[0]?.value).toBe("it's");
    expect(from(`curl x.dev/a`).url).toBe('http://x.dev/a');
  });

  it('only acts on curl commands', () => {
    expect(looksLikeCurl('https://x.dev')).toBe(false);
    expect(looksLikeCurl('  curl https://x.dev')).toBe(true);
    expect(requestFromCurl('curl -s', base)).toBeNull();
    expect(shellWords(`a 'b c' "d\\"e" f\\ g`)).toEqual(['a', 'b c', 'd"e', 'f g']);
  });
});

describe('copy as curl', () => {
  it('writes a command that reads back as the same request', () => {
    const text = toCurl({
      method: 'PATCH',
      url: 'https://x.dev/items/1?q=a b',
      headers: [['Content-Type', 'application/json'], ['X-Note', "it's"]],
      body: { kind: 'text', text: '{"a":1}' },
      timeoutMs: 30_000,
      followRedirects: true,
      verifyTls: false,
    });
    expect(text.split(' \\\n  ')[0]).toBe("curl -X PATCH 'https://x.dev/items/1?q=a b'");
    const back = requestFromCurl(text, base);
    expect(back?.method).toBe('PATCH');
    expect(back?.url).toBe('https://x.dev/items/1?q=a b');
    expect(back?.headers.map((h) => [h.key, h.value])).toEqual([['X-Note', "it's"]]);
    expect(back?.body.mode).toBe('json');
    expect(back?.settings).toMatchObject({ verifyTls: false, followRedirects: true, timeoutMs: 30_000 });
  });
});

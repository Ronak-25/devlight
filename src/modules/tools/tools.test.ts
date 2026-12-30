import { describe, expect, it, vi } from 'vitest';
vi.mock('../../services/fs', () => ({ fsService: {} }));
vi.mock('../editor/editorApi', () => ({ docText: () => null }));
import { distance, fromBase64, fromUrl, layoutJson, readJwt, readTime, toBase64, uuid } from './convert';
import { compareEnv, envNames, withNames } from './envFiles';

const NOW = Date.UTC(2026, 0, 1);

describe('converters', () => {
  it('reads and writes Base64, also the web-safe form', () => {
    expect(fromBase64(toBase64('नमस्ते ✓'))).toBe('नमस्ते ✓');
    expect(toBase64('>>>???', true)).toBe('Pj4-Pz8_');
    expect(fromBase64('Pj4-Pz8_')).toBe('>>>???');
    expect(() => fromBase64('not base64!')).toThrow('not Base64');
    expect(() => fromBase64('/w==')).toThrow('not text');
    expect(fromUrl('a%20b+c')).toBe('a b c');
    expect(() => fromUrl('100%')).toThrow('%');
  });

  it('lays JSON out without changing a value', () => {
    const src = '{"id":12345678901234567890,"n":1.0,"a":[1,{"b":"x: {y}, \\"z\\""}],"e":[],"o":{}}';
    const out = layoutJson(src, 2);
    expect(out).toContain('"id": 12345678901234567890,\n  "n": 1.0');
    expect(out).toContain('"e": [],\n  "o": {}\n}');
    expect(layoutJson(out, 0)).toBe(src);
    expect(() => layoutJson('{a:1}', 2)).toThrow();
  });

  it('reads times by their size', () => {
    const ms = NOW;
    for (const t of [`${ms / 1000}`, `${ms}`, `${ms}000`, `${ms}000000`, '2026-01-01T00:00:00Z']) expect(readTime(t)).toBe(ms);
    expect(() => readTime('soon')).toThrow('Enter');
    expect(distance(NOW + 5 * 60_000, NOW)).toBe('in 5 minutes');
    expect(distance(NOW - 3 * 86_400_000, NOW)).toBe('3 days ago');
  });

  it('says what a token holds and whether it has expired', () => {
    const make = (exp: number) => `Bearer ${toBase64('{"alg":"HS256"}', true)}.${toBase64(`{"sub":"7","exp":${exp}}`, true)}.sig`;
    const old = readJwt(make(NOW / 1000 - 60), NOW);
    expect(old.expired).toBe(true);
    expect(old.payload).toContain('"sub": "7"');
    expect(old.facts[0]).toMatchObject({ name: 'Expires' });
    expect(readJwt(make(NOW / 1000 + 60), NOW).expired).toBe(false);
    expect(() => readJwt('a.b', NOW)).toThrow('three parts');
    expect(() => readJwt('a.b.c', NOW)).toThrow('header');
  });

  it('makes UUIDs of version 4', () => {
    expect(uuid()).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  });
});

describe('.env files', () => {
  const text = '# db\nDB_URL=postgres://a\nexport PORT = 3000 # dev\nEMPTY=\nQUOTED=""\nNOTE= # later\nKEY="line one\nNOT_A_KEY=x"\n#OFF=1\nHASH=a#b\n';

  it('finds the names and whether they have a value', () => {
    expect([...envNames(text)]).toEqual([['DB_URL', true], ['PORT', true], ['EMPTY', false], ['QUOTED', false], ['NOTE', false], ['KEY', true], ['HASH', true]]);
  });

  it('puts what is missing somewhere first', () => {
    const file = (name: string, t: string) => ({ path: name, name, names: envNames(t) });
    const rows = compareEnv([file('.env', 'A=1\nB=2\nD=\n'), file('.env.example', 'A=\nB=\nC=\nD=\n')]);
    expect(rows[0]).toEqual({ name: 'C', states: ['missing', 'empty'] });
    expect(rows.slice(1).map((r) => r.name)).toEqual(['A', 'B', 'D']);
  });

  it('adds names after the last line', () => {
    expect(withNames('A=1', ['B', 'C'])).toBe('A=1\nB=\nC=\n');
    expect(withNames('', ['B'])).toBe('B=\n');
  });
});

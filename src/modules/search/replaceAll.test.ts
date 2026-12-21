import { describe, expect, it } from 'vitest';
import { replaceInText, searchRegExp } from './replaceAll';

const opts = { query: '', caseSensitive: false, wholeWord: false, regex: false };

describe('replace all', () => {
  it('replaces literal text, ignoring case by default', () => {
    const re = searchRegExp({ ...opts, query: 'a.b' })!;
    expect(replaceInText('a.b A.B axb', re, 'X', false)).toEqual({ text: 'X X axb', count: 2 });
  });
  it('respects match case and whole word', () => {
    const re = searchRegExp({ ...opts, query: 'cat', caseSensitive: true, wholeWord: true })!;
    expect(replaceInText('cat Cat concat cat', re, 'dog', false)).toEqual({ text: 'dog Cat concat dog', count: 2 });
  });
  it('uses capture groups with regex and keeps $ literal without', () => {
    const re = searchRegExp({ ...opts, query: '(\\w+)@(\\w+)', regex: true })!;
    expect(replaceInText('ann@x bo@y', re, '$2:$1 ($&) $$', true).text).toBe('x:ann (ann@x) $ y:bo (bo@y) $');
    const lit = searchRegExp({ ...opts, query: 'a' })!;
    expect(replaceInText('a', lit, '$1', false).text).toBe('$1');
  });
  it('treats ^ and $ per line and rejects invalid patterns', () => {
    const re = searchRegExp({ ...opts, query: '^x', regex: true })!;
    expect(replaceInText('x1\nx2\n', re, 'y', true)).toEqual({ text: 'y1\ny2\n', count: 2 });
    expect(searchRegExp({ ...opts, query: '(', regex: true })).toBeNull();
  });
});

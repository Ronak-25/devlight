import { describe, expect, it } from 'vitest';
import { parseCsv, separatorOf } from './csv';

describe('csv', () => {
  it('reads quotes, breaks inside cells, and the line each row starts at', () => {
    const c = parseCsv('\uFEFFname,note\r\n"Shah, R","said ""hi""\nand left"\r\n\r\nB,\r\n');
    expect(c.head).toEqual(['name', 'note']);
    expect(c.rows).toEqual([['Shah, R', 'said "hi"\nand left'], ['B', '']]);
    expect(c.lines).toEqual([2, 5]);
  });
  it('keeps empty cells at the end, with and without a last break', () => {
    expect(parseCsv('a,b,c\n1,,').rows).toEqual([['1', '', '']]);
    expect(parseCsv('a,b,c\n1,,\n').rows).toEqual([['1', '', '']]);
  });
  it('fills short rows and names from the widest', () => {
    const c = parseCsv('a,b\n1\n1,2,3');
    expect(c.head).toEqual(['a', 'b', '']);
    expect(c.rows).toEqual([['1', '', ''], ['1', '2', '3']]);
  });
  it('finds the separator', () => {
    expect(separatorOf('a;b;c\n1,5;2;3\n')).toBe(';');
    expect(separatorOf('a\tb\n1\t2\n')).toBe('\t');
    expect(separatorOf('only\none\n')).toBe(',');
  });
  it('survives a quote that never ends, and nothing at all', () => {
    expect(parseCsv('a,b\n"x,y').rows).toEqual([['x,y', '']]);
    expect(parseCsv('').head).toEqual([]);
  });
  it('is quick on a large file', () => {
    const text = 'id,name,amount\n' + '12345,"Some, name",99.50\n'.repeat(100_000);
    const t = performance.now();
    expect(parseCsv(text).rows.length).toBe(100_000);
    expect(performance.now() - t).toBeLessThan(1500);
  });
});

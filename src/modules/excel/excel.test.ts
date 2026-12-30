import { describe, expect, it } from 'vitest';
import type { ExcelSheet } from '../../types/ipc';
import { plainView } from '../markdown/tableRows';
import { axisOf, upTo } from './axis';
import { colorsOf, contrast } from './paint';
import { cellNamed, columnName, columnsOf, headingsEnd, rowsOf, tabbed, totalsOf } from './sheet';

const sheet = (rows: string[][], more: Partial<ExcelSheet> = {}): ExcelSheet => ({
  names: ['A'],
  shown: 0,
  rows,
  styles: rows.map(() => []),
  looks: [{}],
  lines: rows.map((_, i) => i + 1),
  width: Math.max(...rows.map((r) => r.length)),
  more: false,
  keys: [],
  columns: [],
  heights: [],
  usualWidth: null,
  usualHeight: null,
  merged: [],
  frozen: [0, 0],
  filter: null,
  noGrid: false,
  formulas: [],
  links: [],
  ...more,
});

describe('excel', () => {
  it('names cells as Excel does', () => {
    expect([0, 25, 26, 51, 701, 702].map(columnName)).toEqual(['A', 'Z', 'AA', 'AZ', 'ZZ', 'AAA']);
    expect(['C12', '$ab$3', ' a1 ', 'A0', 'hello', '12'].map(cellNamed)).toEqual([[12, 2], [3, 27], [1, 0], null, null, null]);
  });

  it('finds places among rows of different sizes, without the hidden ones', () => {
    const a = axisOf(upTo(1, 6), (n) => (n === 3 || n === 4 ? 0 : n * 10));
    expect([...a.at]).toEqual([1, 2, 5, 6]);
    expect(a.length).toBe(140);
    expect([-5, 0, 9, 10, 29, 30, 79, 80, 999].map((px) => a.find(px))).toEqual([0, 0, 0, 1, 1, 2, 2, 3, 3]);
    expect([a.place(5), a.place(3)]).toEqual([2, -1]);
    expect([a.span(2, 5), a.span(3, 4), a.span(4, 9)]).toEqual([[1, 2], null, [2, 3]]);
  });

  it('takes the headings from the filter, the frozen rows, or a first row of names', () => {
    const rows = [['No.', 'Order date'], ['1', '02/01/2027'], ['2', '15/12/2026']];
    expect(headingsEnd(sheet(rows))).toBe(1);
    expect(headingsEnd(sheet(rows, { frozen: [2, 0] }))).toBe(2);
    expect(headingsEnd(sheet(rows, { frozen: [2, 0], filter: 3 }))).toBe(3);
    for (const plain of [[['Report'], ['', 'Total', '5']], [['1', '2'], ['3', '4']], [['Only', 'headings']]]) expect(headingsEnd(sheet(plain))).toBe(0);
  });

  it('sorts and filters the rows below the headings, dates by date', () => {
    const s = sheet([['No.', 'Order date'], ['1', '02/01/2027'], ['2', '15/12/2026'], ['3', '']], { keys: [{ column: 1, dates: true, values: [null, 46_389, 46_371] }] });
    const columns = columnsOf(s, new Map(), 1);
    expect([...rowsOf(s, { ...plainView(), sort: { column: 1, down: false } }, columns, 1).at]).toEqual([1, 3, 2, 4]);
    expect([...rowsOf(s, { ...plainView(), only: new Map([[0, new Set(['2'])]]) }, columns, 1).at]).toEqual([1, 3]);
    expect(rowsOf(s, plainView(), columns, 1).count).toBeGreaterThan(4);
  });

  it('uses the sizes of the file, and more height for wrapped text', () => {
    const long = 'word '.repeat(40);
    const s = sheet([[long], [long], ['x']], { looks: [{}, { wrap: true }], styles: [[1], [0], [1]], columns: [[0, 0, 20], [1, 1, 0]], heights: [[3, 30]] });
    const columns = columnsOf(s, new Map(), 1);
    expect([...columns.at].slice(0, 2)).toEqual([0, 2]);
    expect(columns.size(0)).toBe(154);
    const rows = rowsOf(s, plainView(), columns, 1);
    expect(rows.size(0)).toBeGreaterThan(rows.size(1) * 3);
    expect(rows.size(2)).toBe(44);
  });

  it('adds up numbers, money and percentages, not dates or words', () => {
    const of = (...texts: string[]) => totalsOf(texts.map((text) => ({ text, key: null })));
    expect(of('1,250', '50', 'x', '')).toEqual({ count: 3, sum: '1,300', average: '650' });
    expect(of('40%', '20%')).toMatchObject({ sum: '60%', average: '30%' });
    expect(of('a', '5')).toEqual({ count: 2, sum: null, average: null });
    expect(totalsOf([{ text: '01/02/2026', key: NaN }, { text: '(500)', key: -500 }, { text: '700', key: null }])).toMatchObject({ count: 3, sum: '200' });
  });

  it('copies cells as other programs paste them', () => {
    expect(tabbed([['a', 'b\nc'], ['say "hi"', '']])).toBe('a\t"b\nc"\n"say ""hi"""\t');
  });

  it('keeps the colours of the file by day, and readable ones by night', () => {
    expect(colorsOf({ fill: '#c6efce', color: '#006100' }, false)).toEqual({ fill: '#c6efce', color: '#006100' });
    for (const fill of ['#c6efce', '#ffc7ce', '#d9e1f2', '#fff2cc', '#f2f2f2', '#ffff00', '#1f4e78', '#000000'])
      for (const color of [undefined, '#006100', '#9c0006', '#ffffff', '#0563c1']) {
        const c = colorsOf({ fill, ...(color ? { color } : {}) }, true);
        expect(contrast(c.color!, c.fill!), `${fill} ${color}`).toBeGreaterThanOrEqual(4.5);
      }
    expect(colorsOf({ fill: '#ffffff' }, true)).toEqual({ fill: 'var(--bg)', color: null });
  });
});

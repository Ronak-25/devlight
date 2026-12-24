import { arrange, numberOf, plainView, valuesOf } from './tableRows';

const rows = [
  ['Pen', 'Done', '10', '₹1,200'],
  ['apple', 'Open', '9', '₹900'],
  ['Item 10', 'Done', '', '₹2,00,000'],
  ['Item 2', '', '100', '-5'],
];

it('reads numbers as tables write them', () => {
  expect(['1,250', '-3.5', '40%', '₹2,00,000', '$ 5', '−2', '.5'].map(numberOf)).toEqual([1250, -3.5, 40, 200000, 5, -2, 0.5]);
  for (const t of ['', '10 ms', 'v1.2', '1.2.3', '2025-01-02', 'n/a']) expect(numberOf(t), t).toBeNaN();
});

it('finds rows with all the words, in any column and case', () => {
  expect(arrange(rows, { ...plainView(), query: ' DONE  item' })).toEqual([2]);
  expect(arrange(rows, { ...plainView(), query: 'nothing' })).toEqual([]);
  expect(arrange(rows, plainView())).toEqual([0, 1, 2, 3]);
});

it('shows only the chosen values, across columns', () => {
  const v = { ...plainView(), only: new Map([[1, new Set(['Done', ''])]]) };
  expect(arrange(rows, v)).toEqual([0, 2, 3]);
  expect(arrange(rows, { ...v, query: 'item' })).toEqual([2, 3]);
});

it('sorts numbers as numbers and text naturally, with empty cells last both ways', () => {
  const by = (column: number, down: boolean): number[] => arrange(rows, { ...plainView(), sort: { column, down } });
  expect(by(2, false)).toEqual([1, 0, 3, 2]);
  expect(by(2, true)).toEqual([3, 0, 1, 2]);
  expect(by(3, false)).toEqual([3, 1, 0, 2]);
  expect(by(0, false)).toEqual([1, 3, 2, 0]);
  expect(by(1, false)).toEqual([0, 2, 1, 3]);
  expect(by(1, true)).toEqual([1, 0, 2, 3]);
});

it('counts a column’s values in what the other filters leave, keeping chosen ones', () => {
  const v = { ...plainView(), query: 'item', only: new Map([[1, new Set(['Open'])]]) };
  expect(valuesOf(rows, v, 1)).toEqual([
    { value: '', count: 1 },
    { value: 'Done', count: 1 },
    { value: 'Open', count: 0 },
  ]);
});

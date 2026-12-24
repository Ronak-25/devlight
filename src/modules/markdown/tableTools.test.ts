import { vi } from 'vitest';
import { findText } from './findText';
import { markTables, TableTools } from './tableTools';

const html = (rows: string[][], head = ['Name', 'State']): string =>
  `<table><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
const DATA = [['c', 'Done'], ['a', 'Open'], ['b', '<b>Do</b>ne'], ['e', 'Open'], ['d', 'New'], ['f', 'New']];

let host: HTMLElement;
let page: HTMLElement;
let tools: TableTools;
const changed = vi.fn();
const table = (n = 0): HTMLTableElement => page.querySelectorAll('table')[n]!;
const names = (n = 0): string => [...table(n).tBodies[0]!.rows].filter((r) => !r.hidden).map((r) => r.cells[0]!.textContent).join('');
const head = (c: number, n = 0): HTMLElement => table(n).tHead!.rows[0]!.cells[c]!;
const menu = (): HTMLElement | null => host.querySelector('.md-table-menu');
const press = (text: string): void => [...host.querySelectorAll('button')].find((b) => b.textContent === text)!.click();
const tick = (text: string): void => [...menu()!.querySelectorAll('label')].find((l) => l.title === text)!.querySelector('input')!.click();
const type = (text: string): void => {
  const input = table().querySelector('input')!;
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

function show(content: string): void {
  page.innerHTML = content;
  markTables(page);
}

beforeEach(() => {
  document.body.innerHTML = '<div><div></div></div>';
  host = document.body.firstElementChild as HTMLElement;
  page = host.firstElementChild as HTMLElement;
  changed.mockClear();
  tools = new TableTools(host, page, changed);
  show(html(DATA));
});
afterEach(() => tools.destroy());

it('offers it on tables with a header and enough even rows, and adds nothing until used', () => {
  const plain = html(DATA);
  show(plain + html(DATA.slice(0, 5)) + plain.replace('<table>', '<table class="md-meta">') + plain.replace('<td>c</td>', '<td colspan="2">c</td>') + plain.replace('<td>c</td>', ''));
  expect([...page.querySelectorAll('table')].map((t) => t.classList.contains('md-filterable'))).toEqual([true, false, false, false, false]);
  expect(page.querySelectorAll('button, input, caption')).toHaveLength(0);
  expect(host.children).toHaveLength(1);
});

it('has one Filter button, on the table under the pointer', () => {
  table().tBodies[0]!.rows[2]!.cells[0]!.dispatchEvent(new Event('pointerover', { bubbles: true }));
  expect(host.querySelectorAll('.md-table-open')).toHaveLength(1);
  page.dispatchEvent(new Event('scroll'));
  expect(host.querySelectorAll('.md-table-open')).toHaveLength(0);
  table().dispatchEvent(new Event('pointerover', { bubbles: true }));
  press('Filter');
  expect(document.activeElement).toBe(table().querySelector('caption input'));
  expect(host.querySelectorAll('.md-table-open')).toHaveLength(0);
  type('open');
  expect(names()).toBe('ae');
  expect(table().caption!.textContent).toContain('2 of 6 rows');
  expect(changed).toHaveBeenCalled();
});

it('sorts and filters by column, and Clear brings back the table of the file', () => {
  const before = page.innerHTML;
  head(0).click();
  press('A to Z');
  expect(names()).toBe('abcdef');
  expect(head(0).getAttribute('aria-sort')).toBe('ascending');
  press('Z to A');
  expect(names()).toBe('fedcba');
  head(1).click();
  tick('Done');
  expect(names()).toBe('cb');
  tick('New');
  expect(names()).toBe('fdcb');
  tick('Done');
  tick('New');
  expect(names()).toBe('fedcba');
  press('Clear');
  expect(names()).toBe('cabedf');
  expect(menu()).toBeNull();
  expect(page.innerHTML.replaceAll(' style=""', '').replaceAll(' class=""', '').replaceAll(' hidden=""', '')).toBe(before);
});

it('closes the menu with Escape, a click elsewhere, or the same heading', () => {
  head(0).click();
  menu()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(menu()).toBeNull();
  head(0).click();
  document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  expect(menu()).toBeNull();
  head(0).click();
  head(0).click();
  expect(menu()).toBeNull();
});

it('keeps a filter when the table is rendered again, on the right one of two alike', () => {
  show(html(DATA) + html(DATA));
  head(1, 1).click();
  tick('Open');
  show(html(DATA) + html([['z', 'Open'], ...DATA]));
  tools.restore();
  expect([names(0), names(1)]).toEqual(['cabedf', 'zae']);
  const saved = tools.save();
  tools.destroy();
  show(html(DATA) + html(DATA));
  tools = new TableTools(host, page, changed);
  tools.restore(saved);
  expect([names(0), names(1)]).toEqual(['cabedf', 'ae']);
  show('<p>gone</p>');
  tools.restore();
  expect(tools.save()).toEqual([]);
});

it('leaves hidden rows and the filter bar out of ⌘F', () => {
  head(1).click();
  tick('Open');
  expect(findText(page, 'New')).toHaveLength(0);
  expect(findText(page, 'rows')).toHaveLength(0);
  expect(findText(page, 'Open')).toHaveLength(2);
});

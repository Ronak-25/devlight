import type { ExcelSheet } from '../../types/ipc';
import { arrange, isPlain, numberOf, type TableView } from '../markdown/tableRows';
import { axisOf, upTo, type Axis } from './axis';
import { heightOf, ROOM } from './paint';

/** A, B … Z, AA: the name of a column in Excel, from 0. */
export function columnName(i: number): string {
  let out = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  return out;
}

/** "c12" or "$C$12" as [row, column]; null when it is not a cell. */
export function cellNamed(text: string): [row: number, column: number] | null {
  const m = /^\$?([a-z]{1,3})\$?(\d{1,7})$/i.exec(text.trim());
  if (!m) return null;
  const column = [...m[1]!.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
  return Number(m[2]) > 0 ? [Number(m[2]), column] : null;
}

const isWords = (cell: string): boolean => /\p{L}/u.test(cell);

/** Whether the first row names the columns: words, one for nearly every column, with rows below. */
function namesColumns(sheet: ExcelSheet): boolean {
  const [first, next] = sheet.rows;
  if (!first || !next || sheet.keys.some((k) => k.values[0] != null)) return false;
  const filled = first.filter((c) => c.trim() !== '');
  return filled.length >= Math.max(1, sheet.width * 0.6) && filled.every((c) => isWords(c) && c.length <= 80);
}

/** The last row of the headings, 0 when there are none: rows below it are sorted and filtered. */
export function headingsEnd(sheet: ExcelSheet): number {
  if (sheet.filter) return sheet.filter;
  if (sheet.frozen[0] > 0 && sheet.frozen[0] <= 20) return sheet.frozen[0];
  return namesColumns(sheet) ? sheet.lines[0]! : 0;
}

/** Where a row of Excel is in `sheet.rows`, or -1 when it is empty. */
export function rowAt(sheet: ExcelSheet, line: number): number {
  let low = 0;
  let high = sheet.lines.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const at = sheet.lines[mid]!;
    if (at === line) return mid;
    if (at < line) low = mid + 1;
    else high = mid - 1;
  }
  return -1;
}

/** One number for a cell, for sets and maps. */
export const keyOf = (line: number, column: number): number => line * 2048 + column;

/** Empty rows and columns after the last, so that a sheet looks like one. */
const SPARE_ROWS = 30;
const LEAST_COLUMNS = 26;
/** Points and characters to pixels, as Excel does. */
const POINT = 4 / 3;
const CHARACTER = 7;

/** `own`: widths the user gave columns, in pixels at 100%. */
export function columnsOf(sheet: ExcelSheet, own: ReadonlyMap<number, number>, zoom: number): Axis {
  const set = new Map<number, number>();
  for (const [from, to, width] of sheet.columns) for (let c = from; c <= to; c++) set.set(c, width);
  const usual = sheet.usualWidth ?? 9.14;
  const last = Math.max(LEAST_COLUMNS, sheet.width + 3) - 1;
  return axisOf(upTo(0, last), (c) => {
    const file = set.get(c) ?? usual;
    return file === 0 ? 0 : Math.max(12, Math.round((own.get(c) ?? file * CHARACTER * ROOM) * zoom));
  });
}

/** `columns`: at 100%, for the height of wrapped text. */
export function rowsOf(sheet: ExcelSheet, view: TableView, columns: Axis, zoom: number): Axis {
  const set = new Map(sheet.heights);
  const usual = sheet.usualHeight || 15;
  const widths = new Map(Array.from(columns.at, (c, i) => [c, columns.size(i)]));
  const inMerge = new Set(sheet.merged.flatMap(([top, left, bottom, right]) => (top === bottom && left === right ? [] : [keyOf(top, left)])));
  const wraps = sheet.looks.map((l) => l.wrap === true || (l.size ?? 0) > 120);

  const heightAt = (line: number): number => {
    const file = set.get(line);
    if (file === 0) return 0;
    let px = (file ?? usual) * POINT * ROOM;
    const i = rowAt(sheet, line);
    if (i < 0) return px;
    let needed = 0;
    sheet.styles[i]!.forEach((look, c) => {
      const text = sheet.rows[i]![c];
      if (!wraps[look] || !text || inMerge.has(keyOf(line, c))) return;
      const l = sheet.looks[look]!;
      needed = Math.max(needed, heightOf(l.wrap ? text : 'x', l, l.wrap ? (widths.get(c) ?? 64) : Infinity));
    });
    // A height in the file was made for Excel's font: ours may need a line more.
    px = Math.max(px, file === undefined ? Math.min(needed, 545) : Math.min(needed, px * 1.4));
    return px;
  };
  const size = (line: number): number => Math.round(heightAt(line) * zoom);
  if (isPlain(view)) return axisOf(upTo(1, (sheet.lines[sheet.lines.length - 1] ?? 0) + SPARE_ROWS), size);

  const end = headingsEnd(sheet);
  const skip = sheet.lines.findIndex((l) => l > end);
  const first = skip < 0 ? sheet.lines.length : skip;
  const order = arrange(sheet.rows.slice(first), view, sheet.keys.find((k) => k.column === view.sort?.column)?.values.slice(first));
  return axisOf([...upTo(1, end), ...order.map((r) => sheet.lines[r + first]!)], size, false);
}

export interface Totals {
  count: number;
  /** Null: no numbers, or only one. */
  sum: string | null;
  average: string | null;
}

/** Count, sum and average of cells, as the bar below the sheet shows them. */
export function totalsOf(cells: Iterable<{ text: string; key: number | null }>): Totals {
  const show = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
  let count = 0;
  let numbers = 0;
  let percents = 0;
  let sum = 0;
  for (const { text, key } of cells) {
    if (text === '') continue;
    count += 1;
    const isPercent = text.endsWith('%');
    const n = key ?? numberOf(text.trim());
    if (Number.isNaN(n)) continue;
    numbers += 1;
    if (isPercent) percents += 1;
    sum += isPercent ? n / 100 : n;
  }
  if (numbers < 2) return { count, sum: null, average: null };
  const text = (n: number): string => (percents === numbers ? `${show.format(n * 100)}%` : show.format(n));
  return { count, sum: text(sum), average: text(sum / numbers) };
}

/** Cells as other programs paste them: tabs between columns, quotes around cells with lines. */
export function tabbed(rows: readonly (readonly string[])[]): string {
  return rows.map((r) => r.map((c) => (/[\t\n"]/.test(c) ? `"${c.replaceAll('"', '""')}"` : c)).join('\t')).join('\n');
}

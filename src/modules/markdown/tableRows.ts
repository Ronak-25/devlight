/** Sorting and filtering of a table's rows, on their text alone. */

export interface TableView {
  /** Words that must all be in a row, in any column. */
  query: string;
  /** Per column: the values to show. A column that is not here shows all of them. */
  only: Map<number, Set<string>>;
  sort: { column: number; down: boolean } | null;
}

export const plainView = (): TableView => ({ query: '', only: new Map(), sort: null });
export const isPlain = (v: TableView): boolean => v.query.trim() === '' && v.only.size === 0 && v.sort === null;

type Rows = readonly (readonly string[])[];

/** A number as people write it in tables: 1,250 · -3.5 · 40% · ₹2,00,000. Otherwise NaN. */
export function numberOf(text: string): number {
  const m = /^([-+−]?)\s*[$€£¥₹]?\s*(\d[\d,]*(?:\.\d+)?|\.\d+)\s*%?$/.exec(text);
  if (!m) return NaN;
  return Number(m[2]!.replaceAll(',', '')) * (m[1] === '-' || m[1] === '−' ? -1 : 1);
}

const byText = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** `except`: this column's own choice does not count (for the list of its values). */
function shownRows(rows: Rows, view: TableView, except = -1): number[] {
  const words = view.query.toLowerCase().split(/\s+/).filter(Boolean);
  const out: number[] = [];
  rows.forEach((row, i) => {
    for (const [column, values] of view.only) if (column !== except && !values.has(row[column] ?? '')) return;
    if (words.length > 0) {
      const text = row.join('\n').toLowerCase();
      if (!words.every((w) => text.includes(w))) return;
    }
    out.push(i);
  });
  return out;
}

/**
 * The rows to show, as indexes into `rows`, in the order to show them. `keys`: per row, what the
 * sorted column sorts by where its text does not say it.
 */
export function arrange(rows: Rows, view: TableView, keys?: readonly (number | null)[]): number[] {
  const shown = shownRows(rows, view);
  if (!view.sort) return shown;
  const { column, down } = view.sort;
  const text = (i: number): string => rows[i]![column] ?? '';
  const filled = shown.filter((i) => text(i) !== '');
  const numbers = new Map(filled.map((i) => [i, keys?.[i] ?? numberOf(text(i))]));
  const numeric = filled.every((i) => !Number.isNaN(numbers.get(i)));
  const order = (a: number, b: number): number => (numeric ? numbers.get(a)! - numbers.get(b)! : byText.compare(text(a), text(b)));
  // Equal rows keep the file's order both ways; empty cells come last both ways.
  filled.sort((a, b) => (down ? order(b, a) : order(a, b)) || a - b);
  return [...filled, ...shown.filter((i) => text(i) === '')];
}

/** The values of a column in the rows the other filters leave, with how many rows have each. */
export function valuesOf(rows: Rows, view: TableView, column: number): { value: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const v of view.only.get(column) ?? []) counts.set(v, 0);
  for (const i of shownRows(rows, view, column)) {
    const v = rows[i]![column] ?? '';
    counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => byText.compare(a.value, b.value));
}

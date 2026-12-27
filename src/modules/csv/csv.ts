/** Reading comma-, semicolon- and tab-separated text (RFC 4180, forgiving). */
export interface Csv {
  head: string[];
  rows: string[][];
  /** The line each row starts at in the file, from 1. */
  lines: number[];
}

const SEPARATORS = [',', ';', '\t', '|'];

/** The one that splits the first lines most evenly. */
export function separatorOf(text: string): string {
  let best = ',';
  let most = 1;
  for (const sep of SEPARATORS) {
    const { rows } = read(text.slice(0, 20_000), sep, 10);
    const n = rows[0]?.length ?? 0;
    const even = rows.slice(0, -1).filter((r) => r.length === n).length;
    if (n > 1 && even * n > most) {
      best = sep;
      most = even * n;
    }
  }
  return best;
}

function read(text: string, sep: string, limit = Infinity): { rows: string[][]; lines: number[] } {
  const rows: string[][] = [];
  const lines: number[] = [];
  let row: string[] = [];
  let line = 1;
  let start = 1;
  let i = 0;
  const { length } = text;
  const end = (): void => {
    // An empty line is no row.
    if (row.length > 1 || row[0] !== '') {
      rows.push(row);
      lines.push(start);
    }
    row = [];
  };
  while (i < length && rows.length < limit) {
    let cell = '';
    if (text[i] === '"') {
      i += 1;
      for (;;) {
        const q = text.indexOf('"', i);
        const to = q < 0 ? length : q;
        for (let n = text.indexOf('\n', i); n >= 0 && n < to; n = text.indexOf('\n', n + 1)) line += 1;
        cell += text.slice(i, to);
        i = to + 1;
        if (text[i] !== '"' || q < 0) break;
        cell += '"';
        i += 1;
      }
    }
    // Up to the next separator (after a closing quote, normally nothing).
    let to = i;
    while (to < length && text[to] !== sep && text[to] !== '\n') to += 1;
    if (to > i) cell += text.slice(i, text[to] === '\n' && text[to - 1] === '\r' ? to - 1 : to);
    row.push(cell);
    i = to + 1;
    if (to >= length) {
      end();
      return { rows, lines };
    }
    if (text[to] === '\n') {
      end();
      line += 1;
      start = line;
    } else if (i >= length) row.push('');
  }
  if (row.length > 0) end();
  return { rows, lines };
}

export function parseCsv(text: string): Csv {
  const plain = text.replace(/^\uFEFF/, '');
  const { rows, lines } = read(plain, separatorOf(plain));
  const width = rows.reduce((n, r) => Math.max(n, r.length), 0);
  for (const r of rows) while (r.length < width) r.push('');
  const [head = [], ...rest] = rows;
  return { head, rows: rest, lines: lines.slice(1) };
}

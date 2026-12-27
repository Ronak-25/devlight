/** Text of a terminal's screen and history, for finding in it and for links. No xterm import: tested without a browser. */

interface Cell {
  getChars(): string;
  getWidth(): number;
}
export interface Row {
  readonly isWrapped: boolean;
  readonly length: number;
  getCell(x: number): Cell | undefined;
  translateToString(trimRight?: boolean): string;
}
export interface Rows {
  readonly length: number;
  getLine(y: number): Row | undefined;
}

export interface Spot {
  /** Cell and row, both from 0. */
  x: number;
  y: number;
}

/** A line as the program wrote it: rows the terminal wrapped are one. */
export interface Line {
  text: string;
  top: number;
  bottom: number;
  /** The cell a character of `text` is in. */
  spot: (index: number) => Spot;
}

export function lineAt(rows: Rows, y: number): Line | null {
  let top = y;
  while (top > 0 && rows.getLine(top)?.isWrapped) top--;
  const parts: Array<{ from: number; text: string; row: Row }> = [];
  let text = '';
  let bottom = top;
  for (let i = top; ; i++) {
    const row = rows.getLine(i);
    if (!row || (i > top && !row.isWrapped)) break;
    const wraps = rows.getLine(i + 1)?.isWrapped === true;
    const part = row.translateToString(!wraps);
    parts.push({ from: text.length, text: part, row });
    text += part;
    bottom = i;
  }
  if (parts.length === 0) return null;
  const spot = (index: number): Spot => {
    let n = parts.length - 1;
    while (n > 0 && parts[n]!.from > index) n--;
    const { from, row } = parts[n]!;
    let left = index - from;
    // Wide characters take two cells, and some are more than one unit of text.
    let x = 0;
    while (x < row.length) {
      const cell = row.getCell(x);
      const size = cell?.getChars().length || 1;
      if (left < size) break;
      left -= size;
      x += cell?.getWidth() || 1;
    }
    return { x, y: top + n };
  };
  return { text, top, bottom, spot };
}

export interface Match extends Spot {
  /** In cells, over the end of the row where it wraps. */
  length: number;
}

export const MAX_MATCHES = 1_000;

/** Where `query` is, oldest first; of very many, the last ones. */
export function findAll(rows: Rows, cols: number, query: string, matchCase: boolean): Match[] {
  if (!query) return [];
  const re = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), matchCase ? 'g' : 'gi');
  const out: Match[] = [];
  for (let y = rows.length - 1; y >= 0 && out.length < MAX_MATCHES; ) {
    const line = lineAt(rows, y);
    if (!line) break;
    const here = [...line.text.matchAll(re)].map((m) => {
      const a = line.spot(m.index);
      const b = line.spot(m.index + m[0].length - 1);
      const width = rows.getLine(b.y)?.getCell(b.x)?.getWidth() || 1;
      return { ...a, length: (b.y - a.y) * cols + b.x - a.x + width };
    });
    out.push(...here.reverse());
    y = line.top - 1;
  }
  return out.slice(0, MAX_MATCHES).reverse();
}

export interface TextLink {
  from: number;
  to: number;
  url?: string;
  file?: { path: string; line: number | null; column: number | null };
}

const URL_RE = /https?:\/\/[^\s"'<>`]+/g;
// A path with a folder or an extension; then :12, :12:5 or (12,5), or Python's `", line 12`.
const FILE_RE = /((?:~|\.{1,2})?\/?(?:[\w@.+-]+\/)*[\w@+-][\w@.+-]*)(?:(?::(\d+)(?::(\d+))?)|(?:\((\d+)(?:,\s?(\d+))?\))|(?:", line (\d+)))?/g;

/** Web addresses, and what looks like a file; whether it is one is asked when the mouse is there. */
export function linksIn(text: string): TextLink[] {
  const out: TextLink[] = [];
  for (const m of text.matchAll(URL_RE)) {
    // A full stop or bracket after it belongs to the sentence.
    let url = m[0].replace(/[.,;:!?]+$/, '');
    if (url.endsWith(')') && !url.includes('(')) url = url.slice(0, -1);
    if (url.endsWith(']') && !url.includes('[')) url = url.slice(0, -1);
    out.push({ from: m.index, to: m.index + url.length, url });
  }
  const urls = [...out];
  for (const m of text.matchAll(FILE_RE)) {
    const path = m[1]!.replace(/\.+$/, '');
    const from = m.index;
    if (urls.some((u) => from < u.to && from + m[0].length > u.from)) continue;
    // `1.2.3`, `e.g` and plain words are not worth asking about.
    if (!/[a-z_]/i.test(path) || !(path.includes('/') || /\.[a-z][\w]{0,9}$/i.test(path)) || path.length < 3) continue;
    const line = m[2] ?? m[4] ?? m[6];
    const column = m[3] ?? m[5];
    out.push({
      from,
      to: from + (line ? m[0].length : path.length),
      file: { path, line: line ? Number(line) : null, column: column ? Number(column) : null },
    });
  }
  return out;
}

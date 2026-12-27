import { findAll, lineAt, linksIn, type Row, type Rows } from './termText';

/** Rows of `cols` cells; a row that begins with `>` goes on from the one above. CJK takes two cells. */
function screen(cols: number, lines: string[]): Rows {
  const rows = lines.map((raw): Row => {
    const isWrapped = raw.startsWith('>');
    const cells: Array<{ c: string; w: number }> = [];
    for (const c of isWrapped ? raw.slice(1) : raw) {
      const wide = /[\u3000-\u9fff]/.test(c);
      cells.push({ c, w: wide ? 2 : 1 });
      if (wide) cells.push({ c: '', w: 0 });
    }
    while (cells.length < cols) cells.push({ c: '', w: 1 });
    return {
      isWrapped,
      length: cols,
      getCell: (x) => (cells[x] ? { getChars: () => cells[x]!.c, getWidth: () => cells[x]!.w } : undefined),
      translateToString: (trim) => {
        const s = cells.map((k) => (k.w === 0 ? '' : k.c || ' ')).join('');
        return trim ? s.trimEnd() : s;
      },
    };
  });
  return { length: rows.length, getLine: (y) => rows[y] };
}

describe('terminal text', () => {
  it('reads wrapped rows as one line', () => {
    const line = lineAt(screen(5, ['x', 'abcde', '>fgh']), 2)!;
    expect([line.text, line.top, line.bottom]).toEqual(['abcdefgh', 1, 2]);
    expect(line.spot(6)).toEqual({ x: 1, y: 2 });
  });
  it('finds text over a wrap, oldest first', () => {
    expect(findAll(screen(5, ['error', 'an er', '>ror']), 5, 'ERROR', false)).toEqual([
      { x: 0, y: 0, length: 5 },
      { x: 3, y: 1, length: 5 },
    ]);
    expect(findAll(screen(5, ['error']), 5, 'ERROR', true)).toEqual([]);
  });
  it('counts wide characters as two cells', () => {
    expect(findAll(screen(10, ['日本 ok']), 10, 'ok', false)).toEqual([{ x: 5, y: 0, length: 2 }]);
    expect(findAll(screen(10, ['日本']), 10, '本', false)).toEqual([{ x: 2, y: 0, length: 2 }]);
  });
  it('takes the query as it is written', () => {
    expect(findAll(screen(10, ['a.b axb']), 10, 'a.b', false)).toHaveLength(1);
  });
});

describe('linksIn', () => {
  const files = (s: string) => linksIn(s).flatMap((l) => (l.file ? [[l.file.path, l.file.line, l.file.column, s.slice(l.from, l.to)]] : []));
  it('reads the usual ways to name a place in a file', () => {
    expect(files('  at run (src/app.ts:42:7)')).toEqual([['src/app.ts', 42, 7, 'src/app.ts:42:7']]);
    expect(files('src/a.ts(3,9): error TS2304')).toEqual([['src/a.ts', 3, 9, 'src/a.ts(3,9)']]);
    expect(files('  File "/w/util.py", line 12, in run')).toEqual([['/w/util.py', 12, null, '/w/util.py", line 12']]);
    expect(files(' --> src/main.rs:5:1')).toEqual([['src/main.rs', 5, 1, 'src/main.rs:5:1']]);
    expect(files('modified:   ../docs/READ-ME.md')).toEqual([['../docs/READ-ME.md', null, null, '../docs/READ-ME.md']]);
  });
  it('leaves words and versions alone', () => {
    expect(files('Compiled 12 files in 1.25s, version 2.0.1 done.')).toEqual([]);
  });
  it('reads web addresses without what ends the sentence', () => {
    const s = 'See (http://localhost:5173/a?b=1). Or https://x.dev/y.';
    expect(linksIn(s).map((l) => l.url)).toEqual(['http://localhost:5173/a?b=1', 'https://x.dev/y']);
  });
});

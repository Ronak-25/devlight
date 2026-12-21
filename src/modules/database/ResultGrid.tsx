import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { DbResultSet } from '../../types/ipc';
import { notify } from '../../stores/notify';

const ROW = 22;
const OVERSCAN = 10;
const CHAR_PX = 7.2;

function width(header: string, rows: (string | null)[][], col: number): number {
  let longest = header.length;
  for (let i = 0; i < Math.min(rows.length, 200); i++) {
    const v = rows[i]?.[col];
    longest = Math.max(longest, v === null || v === undefined ? 4 : Math.min(v.length, 80));
  }
  return Math.round(Math.min(Math.max(longest * CHAR_PX + 18, 56), 480));
}

/** Tab-separated text, as spreadsheets paste it. */
export function toTsv(r: DbResultSet): string {
  const clean = (v: string | null): string => (v === null ? '' : v.replace(/[\t\r\n]+/g, ' '));
  return [r.columns.map(clean).join('\t'), ...r.rows.map((row) => row.map(clean).join('\t'))].join('\n');
}

async function copy(text: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    notify(`Copied ${what}`);
  } catch {
    notify('Could not copy to the clipboard', 'error');
  }
}

/** Windowed table: only visible rows exist in the DOM. Click selects a cell; ⌘C copies it. */
export function ResultGrid({ result }: { result: DbResultSet }) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(300);
  const [sel, setSel] = useState<[number, number] | null>(null);
  const widths = useMemo(() => result.columns.map((c, i) => width(c, result.rows, i)), [result]);
  const total = widths.reduce((a, b) => a + b, 0) + 48;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setHeight(el.clientHeight);
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    setSel(null);
    setScrollTop(0);
    if (ref.current) ref.current.scrollTop = 0;
  }, [result]);

  const first = Math.max(0, Math.floor(scrollTop / ROW) - OVERSCAN);
  const last = Math.min(result.rows.length, Math.ceil((scrollTop + height) / ROW) + OVERSCAN);
  const template = `48px ${widths.map((w) => `${w}px`).join(' ')}`;

  const onKey = (e: React.KeyboardEvent): void => {
    if (!sel) return;
    const [r, c] = sel;
    if ((e.metaKey || e.ctrlKey) && e.key === 'c') {
      e.preventDefault();
      const v = result.rows[r]?.[c];
      void copy(v ?? '', 'the cell');
      return;
    }
    const moves: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    const m = moves[e.key];
    if (!m) return;
    e.preventDefault();
    const nr = Math.min(Math.max(r + m[0], 0), result.rows.length - 1);
    const nc = Math.min(Math.max(c + m[1], 0), result.columns.length - 1);
    setSel([nr, nc]);
    const el = ref.current;
    if (el) {
      const top = nr * ROW;
      if (top < el.scrollTop) el.scrollTop = top;
      else if (top + ROW * 2 > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW * 2 - el.clientHeight;
    }
  };

  return (
    <div
      className="grid"
      ref={ref}
      tabIndex={0}
      role="grid"
      aria-rowcount={result.rows.length}
      aria-colcount={result.columns.length}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      onKeyDown={onKey}
    >
      <div className="grid__head" style={{ gridTemplateColumns: template, width: total }} role="row">
        <div className="grid__cell grid__num">#</div>
        {result.columns.map((c, i) => (
          <div key={i} className="grid__cell" role="columnheader" title={c}>
            {c}
          </div>
        ))}
      </div>
      <div style={{ height: result.rows.length * ROW, width: total, position: 'relative' }}>
        {result.rows.slice(first, last).map((row, k) => {
          const r = first + k;
          return (
            <div
              key={r}
              className="grid__row"
              role="row"
              style={{ top: r * ROW, gridTemplateColumns: template, width: total }}
            >
              <div className="grid__cell grid__num">{r + 1}</div>
              {row.map((v, c) => (
                <div
                  key={c}
                  role="gridcell"
                  className={`grid__cell${v === null ? ' is-null' : ''}${sel && sel[0] === r && sel[1] === c ? ' is-selected' : ''}`}
                  title={v !== null && v.length > 40 ? v.slice(0, 2000) : undefined}
                  onMouseDown={() => setSel([r, c])}
                  onDoubleClick={() => void copy(v ?? '', 'the cell')}
                >
                  {v === null ? 'NULL' : v}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export { copy as copyText };

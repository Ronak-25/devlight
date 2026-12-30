import './csv.scss';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { computeRange } from '../../components/virtualRange';
import { arrange, isPlain, numberOf, plainView, valuesOf, type TableView } from '../markdown/tableRows';

const ROW = 28;
const MAX_VALUES = 200;
/** Rows looked at for the columns' widths. */
const SAMPLE = 200;
const count = new Intl.NumberFormat();

/** What was set for a table stays while DevLite is open, also when its tab is left. */
const kept = new Map<string, TableView>();

export interface TableData {
  head: readonly string[];
  /** A row may end before its last columns. */
  rows: readonly (readonly string[])[];
  /** The number of each row in the file, from 1. */
  lines: readonly number[];
}

interface Props {
  /** What the sorting and the filters are kept under. */
  id: string;
  data: TableData;
  tools: HTMLElement | null;
  /** A click on a row's number. */
  onLine: (line: number) => void;
}

/** Rows and columns: sort and filter by a column's heading. Only the rows in sight exist. */
export function DataTable({ id, data, tools, onLine }: Props) {
  const [view, setView] = useState<TableView>(() => kept.get(id) ?? plainView());
  const [menu, setMenu] = useState<{ column: number; x: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ top: 0, height: 0 });
  const frame = useRef(0);

  useEffect(() => void kept.set(id, view), [id, view]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = (): void => setScroll((s) => ({ ...s, height: el.clientHeight }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame.current);
    };
  }, []);

  const order = useMemo(() => arrange(data.rows, view), [data, view]);
  const columns = useMemo(
    () =>
      data.head.map((name, i) => {
        const cells = data.rows.slice(0, SAMPLE).map((r) => r[i] ?? '');
        const longest = cells.reduce((n, c) => Math.max(n, c.length), 0);
        return {
          name: name.trim() || `Column ${i + 1}`,
          width: Math.round(Math.min(340, Math.max(72, Math.max(longest * 7.8, name.length * 7.8 + 26) + 26))),
          number: cells.some(Boolean) && cells.every((c) => c === '' || !Number.isNaN(numberOf(c.trim()))),
        };
      }),
    [data],
  );
  const gutter = String(data.lines[data.lines.length - 1] ?? 1).length * 8 + 22;
  const template = `${gutter}px ${columns.map((c) => `${c.width}px`).join(' ')}`;
  const width = columns.reduce((n, c) => n + c.width, gutter);
  const [from, to] = computeRange(scroll.top, scroll.height, ROW, order.length, 10);
  const change = (patch: Partial<TableView>): void => {
    setView((v) => ({ ...v, ...patch }));
    if (box.current) box.current.scrollTop = 0;
  };

  return (
    <div className="csv">
      {tools
        ? createPortal(
            <div className="csv__bar">
              <span className="muted" role="status">
                {order.length === data.rows.length ? `${count.format(order.length)} rows` : `${count.format(order.length)} of ${count.format(data.rows.length)} rows`}
              </span>
              {isPlain(view) ? null : (
                <button type="button" className="btn btn--small" onClick={() => change(plainView())}>
                  Show All
                </button>
              )}
              <input className="input csv__find" type="search" placeholder="Filter rows" aria-label="Filter rows" value={view.query} onChange={(e) => change({ query: e.target.value })} />
            </div>,
            tools,
          )
        : null}
      <div
        className="csv__box"
        ref={box}
        tabIndex={0}
        role="table"
        aria-rowcount={order.length + 1}
        aria-label="Table"
        onScroll={() => {
          setMenu(null);
          cancelAnimationFrame(frame.current);
          frame.current = requestAnimationFrame(() => setScroll((s) => ({ ...s, top: box.current?.scrollTop ?? 0 })));
        }}
      >
        <div className="csv__head" role="row" style={{ gridTemplateColumns: template, width }}>
          <span className="csv__line" />
          {columns.map((c, i) => {
            const sorted = view.sort?.column === i ? (view.sort.down ? 'down' : 'up') : null;
            return (
              <button
                key={i}
                type="button"
                role="columnheader"
                aria-sort={sorted === 'up' ? 'ascending' : sorted === 'down' ? 'descending' : 'none'}
                className={`csv__name ${c.number ? 'is-number' : ''} ${sorted ? `is-${sorted}` : ''} ${view.only.has(i) ? 'is-filtered' : ''}`}
                title={`${c.name}: sort or filter`}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  const area = box.current!.getBoundingClientRect();
                  const x = Math.max(4, Math.min(e.currentTarget.getBoundingClientRect().left - area.left, area.width - 264));
                  setMenu(menu?.column === i ? null : { column: i, x });
                }}
              >
                <span>{c.name}</span>
              </button>
            );
          })}
        </div>
        <div style={{ height: order.length * ROW, width, minWidth: '100%', position: 'relative' }}>
          {order.slice(from, to).map((r, k) => {
            const line = data.lines[r] ?? 1;
            const row = data.rows[r]!;
            return (
              <div key={r} className={`csv__row ${(from + k) % 2 ? 'is-odd' : ''}`} role="row" style={{ gridTemplateColumns: template, width, transform: `translateY(${(from + k) * ROW}px)` }}>
                <button type="button" className="csv__line" title={`Go to line ${line} of the text`} onClick={() => onLine(line)}>
                  {line}
                </button>
                {columns.map((c, i) => {
                  const cell = row[i] ?? '';
                  return (
                    <span key={i} role="cell" className={c.number ? 'is-number' : undefined} title={cell.length > 30 ? cell : undefined}>
                      {cell}
                    </span>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
      {menu ? (
        <ColumnMenu
          key={menu.column}
          name={columns[menu.column]?.name ?? ''}
          sorts={columns[menu.column]?.number ? ['Low to High', 'High to Low'] : ['A to Z', 'Z to A']}
          x={menu.x}
          values={valuesOf(data.rows, view, menu.column)}
          chosen={view.only.get(menu.column) ?? null}
          sort={view.sort?.column === menu.column ? view.sort : null}
          onSort={(down) => {
            change({ sort: down === null ? null : { column: menu.column, down } });
            setMenu(null);
          }}
          onOnly={(set) => {
            const only = new Map(view.only);
            if (set) only.set(menu.column, set);
            else only.delete(menu.column);
            change({ only });
          }}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </div>
  );
}

/** Sorting and filtering by one column. */
export function ColumnMenu(p: {
  name: string;
  sorts: [string, string];
  x: number;
  values: { value: string; count: number }[];
  chosen: Set<string> | null;
  sort: { down: boolean } | null;
  onSort: (down: boolean | null) => void;
  onOnly: (values: Set<string> | null) => void;
  onClose: () => void;
}) {
  const [find, setFind] = useState('');
  const el = useRef<HTMLDivElement>(null);
  const { onClose } = p;
  useEffect(() => {
    el.current?.querySelector('input')?.focus();
    const away = (e: MouseEvent): void => {
      if (!el.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener('mousedown', away);
    return () => window.removeEventListener('mousedown', away);
  }, [onClose]);
  const words = find.trim().toLowerCase();
  const list = p.values.filter((v) => v.value.toLowerCase().includes(words));
  const pick = (value: string): void => {
    const next = new Set(p.chosen ?? []);
    if (!next.delete(value)) next.add(value);
    p.onOnly(next.size > 0 ? next : null);
  };
  return (
    <div
      ref={el}
      className="csv__menu"
      role="dialog"
      aria-label={`Sort or filter by ${p.name}`}
      style={{ left: p.x }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        onClose();
      }}
    >
      <div className="csv__sorts">
        <button type="button" className={`btn btn--small ${p.sort?.down === false ? 'is-on' : ''}`} aria-pressed={p.sort?.down === false} onClick={() => p.onSort(p.sort?.down === false ? null : false)}>
          {p.sorts[0]}
        </button>
        <button type="button" className={`btn btn--small ${p.sort?.down === true ? 'is-on' : ''}`} aria-pressed={p.sort?.down === true} onClick={() => p.onSort(p.sort?.down === true ? null : true)}>
          {p.sorts[1]}
        </button>
        {p.chosen ? (
          <button type="button" className="btn btn--small" onClick={() => p.onOnly(null)}>
            All Values
          </button>
        ) : null}
      </div>
      <input className="input" type="search" placeholder={`Find in ${p.name}`} aria-label={`Find in ${p.name}`} value={find} onChange={(e) => setFind(e.target.value)} />
      <div className="csv__values">
        {list.slice(0, MAX_VALUES).map((v) => (
          <label key={v.value}>
            <input type="checkbox" checked={p.chosen?.has(v.value) ?? false} onChange={() => pick(v.value)} />
            <span>{v.value || '(empty)'}</span>
            <small>{v.count}</small>
          </label>
        ))}
        {list.length === 0 ? <p className="muted">Nothing matches.</p> : null}
        {list.length > MAX_VALUES ? <p className="muted">{count.format(list.length - MAX_VALUES)} more. Type to narrow the list.</p> : null}
      </div>
    </div>
  );
}

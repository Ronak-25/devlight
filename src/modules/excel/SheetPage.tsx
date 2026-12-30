import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { openContextMenu } from '../../components/ContextMenu';
import { markdownService } from '../../services/markdown';
import { notify } from '../../stores/notify';
import type { ExcelRange, ExcelSheet } from '../../types/ipc';
import { isMacPlatform, matchShortcut } from '../../utils/shortcuts';
import { ColumnMenu } from '../csv/DataTable';
import { isPlain, plainView, valuesOf, type TableView } from '../markdown/tableRows';
import { useSettingsStore } from '../settings/settingsStore';
import type { Axis } from './axis';
import { fontPx, styleOf, TEXT, widthOf } from './paint';
import { cellNamed, columnName, columnsOf, headingsEnd, keyOf, rowAt, rowsOf, tabbed, totalsOf } from './sheet';

/** A place in the grid as shown: row, then column. */
type Place = readonly [row: number, column: number];
interface Selection {
  /** Where it began, and the cell with the focus. */
  from: Place;
  /** Where it was dragged or extended to. */
  to: Place;
}
interface Box {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

const ZOOMS = [0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2];
const HEAD = 24;
const MAX_FOUND = 5000;
/** Rows and columns are drawn in steps of this many, so that scrolling seldom draws. */
const ROW_STEP = 12;
const COLUMN_STEP = 4;

interface Kept {
  view: TableView;
  widths: ReadonlyMap<number, number>;
  selection: Selection;
  top: number;
  left: number;
}
/** How each sheet was left, while DevLite is open. */
const kept = new Map<string, Kept>();
let lastZoom = 1;

const count = new Intl.NumberFormat();
const boxOf = (s: Selection): Box => ({
  top: Math.min(s.from[0], s.to[0]),
  left: Math.min(s.from[1], s.to[1]),
  bottom: Math.max(s.from[0], s.to[0]),
  right: Math.max(s.from[1], s.to[1]),
});

interface Props {
  id: string;
  sheet: ExcelSheet;
  tools: HTMLElement | null;
  /** The workbook's sheets, at the start of the bar below. */
  tabs: ReactNode;
}

/** One sheet as Excel shows it: to look at, select, copy, find, sort and filter. */
export function SheetPage({ id, sheet, tools, tabs }: Props) {
  const was = useRef(kept.get(id)).current;
  const dark = useSettingsStore((s) => s.theme === 'dark');
  const [zoom, setZoom] = useState(lastZoom);
  const [view, setView] = useState<TableView>(() => was?.view ?? plainView());
  const [widths, setWidths] = useState<ReadonlyMap<number, number>>(() => was?.widths ?? new Map());
  /** The same, once a column is let go: row heights follow only then. */
  const [settled, setSettled] = useState(widths);
  const [selection, setSelection] = useState<Selection>(() => was?.selection ?? { from: [0, 0], to: [0, 0] });
  const [menu, setMenu] = useState<{ column: number; x: number } | null>(null);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const grid = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const find = useRef<HTMLInputElement>(null);

  const end = useMemo(() => headingsEnd(sheet), [sheet]);
  const columns = useMemo(() => columnsOf(sheet, widths, zoom), [sheet, widths, zoom]);
  const rows = useMemo(() => rowsOf(sheet, view, columnsOf(sheet, settled, 1), zoom), [sheet, view, settled, zoom]);
  /** Rows with something in them, below the headings. */
  const body = useMemo(() => {
    const first = sheet.lines.findIndex((l) => l > end);
    return first < 0 ? [] : sheet.rows.slice(first);
  }, [sheet, end]);
  const formulas = useMemo(() => new Map(sheet.formulas.map(([r, c, text]) => [keyOf(r, c), text])), [sheet]);
  const links = useMemo(() => new Map(sheet.links.map(([r, c, to]) => [keyOf(r, c), to])), [sheet]);
  const styles = useMemo(() => sheet.looks.map((l) => styleOf(l, dark, zoom)), [sheet, dark, zoom]);
  /** Merged cells; in another order only those within one row are still whole. */
  const merged = useMemo(() => {
    const plain = isPlain(view);
    return sheet.merged.filter(([top, left, bottom, right]) => (plain || top === bottom) && (top !== bottom || left !== right));
  }, [sheet, view]);

  const textAt = useCallback(
    (r: number, c: number): string => {
      const i = rowAt(sheet, rows.at[r] ?? 0);
      return i < 0 ? '' : (sheet.rows[i]![columns.at[c] ?? 0] ?? '');
    },
    [sheet, rows, columns],
  );
  /** A merged cell as places, when one covers a place. */
  const mergeAt = useCallback(
    (r: number, c: number): Box | null => {
      const [line, column] = [rows.at[r]!, columns.at[c]!];
      const m = merged.find(([top, left, bottom, right]) => line >= top && line <= bottom && column >= left && column <= right);
      return m ? placesOf(m, rows, columns) : null;
    },
    [merged, rows, columns],
  );
  /** The selection with every merged cell it touches. */
  const box = useMemo(() => {
    const out = boxOf(selection);
    // Not for whole rows and columns: a title over all columns would make one column all of them.
    const whole = (out.top === 0 && out.bottom === rows.count - 1) || (out.left === 0 && out.right === columns.count - 1);
    const boxes = whole ? [] : merged.map((m) => placesOf(m, rows, columns));
    for (let grew = true; grew; ) {
      grew = false;
      for (const m of boxes) {
        if (!m || m.top > out.bottom || m.bottom < out.top || m.left > out.right || m.right < out.left) continue;
        if (m.top >= out.top && m.bottom <= out.bottom && m.left >= out.left && m.right <= out.right) continue;
        out.top = Math.min(out.top, m.top);
        out.left = Math.min(out.left, m.left);
        out.bottom = Math.max(out.bottom, m.bottom);
        out.right = Math.max(out.right, m.right);
        grew = true;
      }
    }
    return out;
  }, [selection, merged, rows, columns]);

  // ---- the cell with the focus -----------------------------------------------------------------
  const focus = mergeAt(selection.from[0], selection.from[1]);
  const at: Place = focus ? [focus.top, focus.left] : selection.from;
  const line = rows.at[at[0]] ?? 1;
  const column = columns.at[at[1]] ?? 0;
  const text = textAt(at[0], at[1]);
  const formula = formulas.get(keyOf(line, column));
  const link = links.get(keyOf(line, column));
  const single = focus ? focus.top === box.top && focus.left === box.left && focus.bottom === box.bottom && focus.right === box.right : box.top === box.bottom && box.left === box.right;

  // ---- what is frozen --------------------------------------------------------------------------
  const [size, setSize] = useState({ width: 0, height: 0 });
  const gutter = Math.max(36, String(rows.at.reduce((n, l) => Math.max(n, l), 0)).length * 8 + 16);
  const still = useMemo(() => {
    const [r, c] = sheet.frozen;
    // Headings stay in sight, also where the file does not say so.
    const top = r > 0 ? r : end <= 5 ? end : 0;
    let frozenRows = 0;
    while (frozenRows < rows.count && rows.at[frozenRows]! <= top) frozenRows += 1;
    let frozenColumns = 0;
    while (frozenColumns < columns.count && columns.at[frozenColumns]! < c) frozenColumns += 1;
    // In a small window they would leave no room for the rest.
    if ((rows.start[frozenRows] ?? 0) > (size.height - HEAD) * 0.6) frozenRows = 0;
    if ((columns.start[frozenColumns] ?? 0) > (size.width - gutter) * 0.6) frozenColumns = 0;
    return { rows: frozenRows, columns: frozenColumns, height: rows.start[frozenRows] ?? 0, width: columns.start[frozenColumns] ?? 0 };
  }, [sheet, end, rows, columns, size, gutter]);

  // ---- what is in sight ------------------------------------------------------------------------
  const [range, setRange] = useState<Box>({ top: 0, left: 0, bottom: 40, right: 16 });
  const look = useCallback(() => {
    const el = grid.current;
    if (!el) return;
    const top = rows.find(still.height + el.scrollTop);
    const left = columns.find(still.width + el.scrollLeft);
    const bottom = rows.find(el.scrollTop + el.clientHeight - HEAD) + 1;
    const right = columns.find(el.scrollLeft + el.clientWidth - gutter) + 1;
    const next = {
      top: Math.max(still.rows, Math.floor(top / ROW_STEP - 0.5) * ROW_STEP),
      left: Math.max(still.columns, Math.floor(left / COLUMN_STEP - 0.5) * COLUMN_STEP),
      bottom: Math.min(rows.count, Math.ceil(bottom / ROW_STEP + 0.5) * ROW_STEP),
      right: Math.min(columns.count, Math.ceil(right / COLUMN_STEP + 0.5) * COLUMN_STEP),
    };
    setRange((had) => (had.top === next.top && had.left === next.left && had.bottom === next.bottom && had.right === next.right ? had : next));
  }, [rows, columns, still, gutter]);
  useLayoutEffect(look, [look, size]);
  useLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    const measure = (): void => setSize((s) => (s.width === el.clientWidth && s.height === el.clientHeight ? s : { width: el.clientWidth, height: el.clientHeight }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Back to where it was left.
  const latest = useRef<Kept>(null!);
  latest.current = { view, widths, selection, top: grid.current?.scrollTop ?? was?.top ?? 0, left: grid.current?.scrollLeft ?? was?.left ?? 0 };
  useLayoutEffect(() => {
    const el = grid.current!;
    el.scrollTop = was?.top ?? 0;
    el.scrollLeft = was?.left ?? 0;
    return () => void kept.set(id, { ...latest.current, top: el.scrollTop, left: el.scrollLeft });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  // The same cells stay in sight when it is zoomed.
  const zoomed = useRef(zoom);
  useLayoutEffect(() => {
    const el = grid.current!;
    const by = zoom / zoomed.current;
    zoomed.current = lastZoom = zoom;
    if (by !== 1) {
      el.scrollTop *= by;
      el.scrollLeft *= by;
    }
  }, [zoom]);

  const show = useCallback(
    ([r, c]: Place) => {
      const el = grid.current;
      if (!el) return;
      if (r >= still.rows) {
        const [a, b] = [rows.start[r]! - still.height, rows.start[r + 1]! - HEAD];
        if (a < el.scrollTop) el.scrollTop = a;
        else if (b > el.scrollTop + el.clientHeight - HEAD * 2) el.scrollTop = Math.min(a, b - el.clientHeight + HEAD * 2);
      }
      if (c >= still.columns) {
        const [a, b] = [columns.start[c]! - still.width, columns.start[c + 1]! + gutter];
        if (a < el.scrollLeft) el.scrollLeft = a;
        else if (b > el.scrollLeft + el.clientWidth) el.scrollLeft = Math.min(a, b - el.clientWidth);
      }
    },
    [rows, columns, still, gutter],
  );
  const select = useCallback(
    (from: Place, to: Place = from) => {
      setSelection({ from, to });
      show(to);
    },
    [show],
  );
  const change = (patch: Partial<TableView>): void => {
    setView((v) => ({ ...v, ...patch }));
    setSelection({ from: [0, 0], to: [0, 0] });
    if (grid.current) grid.current.scrollTop = 0;
  };

  // ---- finding ---------------------------------------------------------------------------------
  const words = useDeferredValue(query.trim().toLowerCase());
  const found = useMemo(() => {
    const out: Place[] = [];
    if (!words) return out;
    for (let r = 0; r < rows.count && out.length < MAX_FOUND; r++) {
      const i = rowAt(sheet, rows.at[r]!);
      if (i < 0) continue;
      sheet.rows[i]!.forEach((cell, c) => {
        if (!cell || !cell.toLowerCase().includes(words)) return;
        const p = columns.place(c);
        if (p >= 0) out.push([r, p]);
      });
    }
    return out;
  }, [words, sheet, rows, columns]);
  const marked = useMemo(() => new Set(found.map(([r, c]) => keyOf(rows.at[r]!, columns.at[c]!))), [found, rows, columns]);
  const current = found.findIndex(([r, c]) => r === at[0] && c === at[1]);
  const step = (by: 1 | -1): void => {
    if (found.length === 0) return;
    let next = current + by;
    if (current < 0) {
      // From the selected cell on.
      const after = found.findIndex(([r, c]) => r > at[0] || (r === at[0] && c > at[1]));
      next = by > 0 ? after : (after < 0 ? found.length : after) - 1;
      if (after < 0 && by > 0) next = 0;
    }
    select(found[(next + found.length) % found.length]!);
  };
  useEffect(() => {
    const mac = isMacPlatform();
    const onKey = (e: KeyboardEvent): void => {
      if (!matchShortcut(e, 'Mod+F', mac)) return;
      const t = e.target instanceof Element ? e.target : document.body;
      const pane = page.current?.closest('.editor-pane');
      if (t.closest('dialog') || !pane || !(pane.contains(t) || (t === document.body && pane.classList.contains('is-focused')))) return;
      e.preventDefault();
      e.stopPropagation();
      find.current?.focus();
      find.current?.select();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // ---- copying ---------------------------------------------------------------------------------
  /** The part of the selection that can have something in it. */
  const used = useMemo(() => {
    const last = sheet.lines[sheet.lines.length - 1] ?? 0;
    const bottom = isPlain(view) ? Math.max(0, rows.from(last + 1) - 1) : rows.count - 1;
    const right = Math.max(0, columns.from(sheet.width) - 1);
    return { ...box, bottom: Math.min(box.bottom, Math.max(bottom, box.top)), right: Math.min(box.right, Math.max(right, box.left)) };
  }, [box, sheet, rows, columns, view]);
  const copy = useCallback(() => {
    const out: string[][] = [];
    for (let r = used.top; r <= used.bottom; r++) {
      const cells: string[] = [];
      for (let c = used.left; c <= used.right; c++) cells.push(textAt(r, c));
      out.push(cells);
    }
    const cells = out.length * (out[0]?.length ?? 0);
    // One cell as it is; quotes are only for telling cells apart.
    navigator.clipboard.writeText(single ? (out[0]?.[0] ?? '') : tabbed(out)).then(
      () => notify(single ? 'Copied the cell' : `Copied ${count.format(cells)} cells`),
      () => notify('Could not copy to the clipboard', 'error'),
    );
  }, [used, single, textAt]);
  const all = (): void => setSelection({ from: [0, 0], to: [rows.count - 1, columns.count - 1] });
  const openLink = (to: string): void => void markdownService.openExternal(to).catch(() => notify('Could not open the link', 'error'));

  const totals = useMemo(() => {
    if (single) return null;
    const keys = new Map(sheet.keys.map((k) => [k.column, k]));
    function* cells(): Generator<{ text: string; key: number | null }> {
      for (let r = used.top; r <= used.bottom; r++) {
        const i = rowAt(sheet, rows.at[r]!);
        if (i < 0) continue;
        for (let c = used.left; c <= used.right; c++) {
          const n = columns.at[c]!;
          const own = keys.get(n);
          const key = own?.values[i] ?? null;
          yield { text: sheet.rows[i]![n] ?? '', key: own?.dates && key !== null ? NaN : key };
        }
      }
    }
    return totalsOf(cells());
  }, [single, used, sheet, rows, columns]);

  // ---- mouse -----------------------------------------------------------------------------------
  const hit = (x: number, y: number): { r: number; c: number; head: boolean; side: boolean } => {
    const el = grid.current!;
    const area = el.getBoundingClientRect();
    const [px, py] = [x - area.left - gutter, y - area.top - HEAD];
    return {
      r: rows.find(py < still.height ? Math.max(0, py) : py + el.scrollTop),
      c: columns.find(px < still.width ? Math.max(0, px) : px + el.scrollLeft),
      head: py < 0,
      side: px < 0,
    };
  };
  const onPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
    const el = grid.current!;
    if (e.button !== 0 || (e.target as Element).closest('button')) return;
    // Not on the scroll bars.
    const area = el.getBoundingClientRect();
    if (e.clientX - area.left >= el.clientWidth || e.clientY - area.top >= el.clientHeight) return;
    setMenu(null);
    const edge = (e.target as Element).closest<HTMLElement>('[data-edge]');
    if (edge) {
      resize(e, Number(edge.dataset['edge']));
      return;
    }
    const start = hit(e.clientX, e.clientY);
    if (start.head && start.side) {
      all();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && !start.head && !start.side) {
      const to = links.get(keyOf(rows.at[start.r]!, columns.at[start.c]!));
      if (to) {
        openLink(to);
        return;
      }
    }
    const lastRow = rows.count - 1;
    const lastColumn = columns.count - 1;
    // A heading selects its whole row or column.
    const from: Place = e.shiftKey ? selection.from : start.head ? [0, start.c] : start.side ? [start.r, 0] : [start.r, start.c];
    const reach = (h: { r: number; c: number }): Place => (start.head ? [lastRow, h.c] : start.side ? [h.r, lastColumn] : [h.r, h.c]);
    setSelection({ from, to: reach(start) });

    let [x, y] = [e.clientX, e.clientY];
    let frame = 0;
    const extend = (): void => {
      frame = 0;
      // Dragging past an edge scrolls.
      const over = (v: number, low: number, high: number): number => (v < low ? v - low : v > high ? v - high : 0);
      const dx = start.side ? 0 : over(x, area.left + gutter + still.width, area.left + el.clientWidth);
      const dy = start.head ? 0 : over(y, area.top + HEAD + still.height, area.top + el.clientHeight);
      const moving = (dx !== 0 && x !== e.clientX) || (dy !== 0 && y !== e.clientY);
      if (moving) {
        el.scrollLeft += Math.max(-40, Math.min(40, dx / 2));
        el.scrollTop += Math.max(-40, Math.min(40, dy / 2));
      }
      const inside = (v: number, low: number, high: number): number => Math.max(low, Math.min(high, v));
      const to = reach(hit(inside(x, area.left + gutter, area.left + el.clientWidth - 1), inside(y, area.top + HEAD, area.top + el.clientHeight - 1)));
      setSelection((s) => (s.to[0] === to[0] && s.to[1] === to[1] ? s : { ...s, to }));
      if (moving) frame = requestAnimationFrame(extend);
    };
    const move = (m: globalThis.PointerEvent): void => {
      [x, y] = [m.clientX, m.clientY];
      frame ||= requestAnimationFrame(extend);
    };
    const up = (): void => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  const setWidth = (c: number, px: number): ReadonlyMap<number, number> => new Map(widths).set(columns.at[c]!, Math.max(16, Math.min(1200, px)));
  const resize = (e: PointerEvent, c: number): void => {
    e.preventDefault();
    const x = e.clientX;
    const had = columns.size(c);
    let next = widths;
    const move = (m: globalThis.PointerEvent): void => {
      next = setWidth(c, (had + m.clientX - x) / zoom);
      setWidths(next);
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setSettled(next);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  /** As wide as its longest text. */
  const fit = (c: number): void => {
    const n = columns.at[c]!;
    let longest = 0;
    sheet.rows.forEach((r, i) => {
      const cell = r[n];
      if (!cell || i > 20_000) return;
      const l = sheet.looks[sheet.styles[i]![n] ?? 0]!;
      for (const part of cell.split('\n')) if (part.length * 4 < 1200) longest = Math.max(longest, widthOf(part, l) + (l.indent ?? 0) * 9);
    });
    const next = setWidth(c, longest > 0 ? Math.min(600, longest + 16) : 64);
    setWidths(next);
    setSettled(next);
  };

  // ---- keys ------------------------------------------------------------------------------------
  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.target !== grid.current) return;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'c') copy();
    else if (mod && key === 'a') all();
    else {
      const go = goal(e, mod);
      if (!go) return;
      // Frozen cells are always in sight, so going to them would not scroll.
      if (e.key === 'Home' && grid.current) {
        grid.current.scrollLeft = 0;
        if (mod) grid.current.scrollTop = 0;
      }
      if (e.shiftKey && e.key !== 'Tab' && e.key !== 'Enter') select(selection.from, go);
      else select(go);
    }
    e.preventDefault();
    e.stopPropagation();
  };
  const goal = (e: React.KeyboardEvent, mod: boolean): Place | null => {
    const extending = e.shiftKey && e.key !== 'Tab' && e.key !== 'Enter';
    const [r, c] = extending ? selection.to : at;
    const lastRow = rows.count - 1;
    const lastColumn = columns.count - 1;
    const within = (n: number, last: number): number => Math.max(0, Math.min(last, n));
    // A merged cell is left at its other side.
    const over = extending ? null : mergeAt(r, c);
    const move = (dr: number, dc: number): Place => {
      if (mod) return edgeFrom([r, c], dr, dc);
      const nr = dr > 0 ? (over?.bottom ?? r) + 1 : dr < 0 ? r - 1 : r;
      const nc = dc > 0 ? (over?.right ?? c) + 1 : dc < 0 ? c - 1 : c;
      return [within(nr, lastRow), within(nc, lastColumn)];
    };
    const rowsPerPage = Math.max(1, rows.find(rows.start[r]! + (grid.current?.clientHeight ?? 400) - HEAD - still.height) - r - 1);
    const lastUsed: Place = [Math.max(0, rows.from((sheet.lines[sheet.lines.length - 1] ?? 1) + 1) - 1), Math.max(0, columns.from(sheet.width) - 1)];
    switch (e.key) {
      case 'ArrowUp':
        return move(-1, 0);
      case 'ArrowDown':
        return move(1, 0);
      case 'ArrowLeft':
        return move(0, -1);
      case 'ArrowRight':
        return move(0, 1);
      case 'Enter':
        return move(e.shiftKey ? -1 : 1, 0);
      case 'Tab':
        // At the end of a row, Tab leaves the sheet as it leaves any other control.
        return (e.shiftKey ? c === 0 : c >= lastUsed[1]) ? null : move(0, e.shiftKey ? -1 : 1);
      case 'Home':
        return mod ? [0, 0] : [r, 0];
      case 'End':
        return mod ? lastUsed : [r, lastUsed[1]];
      case 'PageUp':
        return [within(r - rowsPerPage, lastRow), c];
      case 'PageDown':
        return [within(r + rowsPerPage, lastRow), c];
      default:
        return null;
    }
  };
  /** The end of the filled cells in a direction, or the next filled one, as ⌘ with an arrow goes. */
  const edgeFrom = ([r, c]: Place, dr: number, dc: number): Place => {
    const inside = (a: number, b: number): boolean => a >= 0 && b >= 0 && a < rows.count && b < columns.count;
    const filled = (a: number, b: number): boolean => inside(a, b) && textAt(a, b) !== '';
    let [a, b] = [r + dr, c + dc];
    if (!inside(a, b)) return [r, c];
    const running = filled(r, c) && filled(a, b);
    while (inside(a + dr, b + dc) && (running ? filled(a + dr, b + dc) : !filled(a, b))) [a, b] = [a + dr, b + dc];
    return [a, b];
  };

  const onContextMenu = (e: React.MouseEvent): void => {
    e.preventDefault();
    const h = hit(e.clientX, e.clientY);
    let to = link;
    if (!h.head && !h.side && (h.r < box.top || h.r > box.bottom || h.c < box.left || h.c > box.right)) {
      setSelection({ from: [h.r, h.c], to: [h.r, h.c] });
      to = links.get(keyOf(rows.at[h.r]!, columns.at[h.c]!));
    }
    const target = to;
    // After the selection is drawn, so that Copy takes the new one.
    requestAnimationFrame(() =>
      openContextMenu(e.clientX, e.clientY, [
        { label: 'Copy', hint: '⌘C', run: () => copyNow.current() },
        { label: 'Select All', hint: '⌘A', run: all },
        ...(target ? ['separator' as const, { label: 'Open Link', title: target, run: () => openLink(target) }] : []),
      ]),
    );
  };
  const copyNow = useRef(copy);
  copyNow.current = copy;

  const zoomBy = (by: 1 | -1): void => setZoom((z) => (by > 0 ? ZOOMS.find((n) => n > z + 0.01) : [...ZOOMS].reverse().find((n) => n < z - 0.01)) ?? z);
  const wheel = useRef(0);
  useEffect(() => {
    const el = grid.current!;
    // Pinching, or ⌘ with the wheel. (React's own listener could not stop the page's zoom.)
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      wheel.current += e.deltaY;
      if (Math.abs(wheel.current) < 24) return;
      zoomBy(wheel.current < 0 ? 1 : -1);
      wheel.current = 0;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const shownRows = rows.count - (end > 0 ? rows.from(end + 1) : 0);
  const name = single ? `${columnName(column)}${line}` : `${box.bottom - box.top + 1}R × ${box.right - box.left + 1}C`;
  const cellProps = { sheet, rows, columns, styles, merged, marked, links, zoom };
  const headProps = { columns, box, view, sortable: body.length > 1, width: sheet.width, onMenu: (c: number, x: number) => setMenu((m) => (m?.column === c ? null : { column: c, x })), onFit: fit, grid };
  const marks = (top: number, left: number) => <Marks box={box} focus={focus ?? { top: at[0], bottom: at[0], left: at[1], right: at[1] }} rows={rows} columns={columns} top={top} left={left} single={single} />;
  const menuKeys = menu ? sheet.keys.find((k) => k.column === menu.column) : undefined;

  return (
    <div className="sheet" ref={page}>
      {tools
        ? createPortal(
            <div className="sheet__tools">
              {isPlain(view) ? null : (
                <>
                  <span className="muted" role="status">
                    {shownRows === body.length ? 'Sorted' : `${count.format(shownRows)} of ${count.format(body.length)} rows`}
                  </span>
                  <button type="button" className="btn btn--small" onClick={() => change(plainView())}>
                    Show All
                  </button>
                </>
              )}
              <span className="sheet__find">
                <input
                  ref={find}
                  className="input"
                  type="search"
                  placeholder="Find in sheet"
                  aria-label="Find in sheet"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') step(e.shiftKey ? -1 : 1);
                    else if (e.key === 'Escape') {
                      setQuery('');
                      grid.current?.focus();
                    } else return;
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                />
                {words ? (
                  <small role="status">{found.length === 0 ? 'None' : `${current >= 0 ? `${count.format(current + 1)} of ` : ''}${count.format(found.length)}${found.length >= MAX_FOUND ? '+' : ''}`}</small>
                ) : null}
              </span>
              <span className="sheet__steps">
                <button type="button" aria-label="Previous match" title="Previous (⇧⏎)" disabled={found.length === 0} onClick={() => step(-1)} />
                <button type="button" aria-label="Next match" title="Next (⏎)" disabled={found.length === 0} onClick={() => step(1)} />
              </span>
            </div>,
            tools,
          )
        : null}

      <div className={`sheet__bar ${open ? 'is-open' : ''}`}>
        <NameBox
          name={name}
          onGo={(cell) => {
            const place: Place = [rows.place(cell[0]), columns.place(cell[1])];
            if (place[0] < 0 || place[1] < 0) return false;
            select(place);
            grid.current?.focus();
            return true;
          }}
        />
        <div className="sheet__text" aria-live="polite" title={formula ? 'The formula of this cell' : undefined}>
          {formula ? `=${formula}` : text}
        </div>
        {link ? (
          <button type="button" className="btn btn--small" title={link} onClick={() => openLink(link)}>
            Open Link
          </button>
        ) : null}
        <button type="button" className="sheet__open" aria-expanded={open} aria-label="Show the whole text" title={open ? 'One line' : 'Show the whole text'} onClick={() => setOpen(!open)} />
      </div>

      <div className="sheet__area">
        <div
          className={`sheet__grid ${sheet.noGrid ? 'has-no-lines' : ''}`}
          ref={grid}
          tabIndex={0}
          role="grid"
          aria-readonly
          aria-rowcount={rows.count}
          aria-colcount={columns.count}
          aria-label="Sheet"
          style={{ fontSize: TEXT * zoom, '--row': `${HEAD}px` } as CSSProperties}
          onScroll={() => {
            if (menu) setMenu(null);
            look();
          }}
          onPointerDown={onPointerDown}
          onKeyDown={onKeyDown}
          onContextMenu={onContextMenu}
        >
          <div className="sheet__all" style={{ gridTemplateColumns: `${gutter + still.width}px ${Math.max(0, columns.length - still.width)}px`, gridTemplateRows: `${HEAD + still.height}px ${Math.max(0, rows.length - still.height)}px` }}>
            <div className={`sheet__corner ${still.rows ? 'has-rows' : ''} ${still.columns ? 'has-columns' : ''}`}>
              <button type="button" tabIndex={-1} className="sheet__every" style={{ width: gutter, height: HEAD }} aria-label="Select all" title="Select all" onClick={all} />
              <Heads {...headProps} from={0} to={still.columns} left={0} shift={gutter} />
              <Sides rows={rows} box={box} from={0} to={still.rows} top={0} shift={HEAD} width={gutter} />
              <div className="sheet__cells" style={{ top: HEAD, left: gutter, width: still.width, height: still.height }}>
                <Cells {...cellProps} top={0} bottom={still.rows} left={0} right={still.columns} />
                {marks(0, 0)}
              </div>
            </div>
            <div className={`sheet__top ${still.rows ? 'has-rows' : ''}`}>
              <Heads {...headProps} from={range.left} to={range.right} left={still.width} shift={0} />
              <div className="sheet__cells" style={{ top: HEAD, left: 0, right: 0, height: still.height }}>
                <Cells {...cellProps} top={0} bottom={still.rows} left={range.left} right={range.right} originLeft={still.width} />
                {marks(0, still.width)}
              </div>
            </div>
            <div className={`sheet__side ${still.columns ? 'has-columns' : ''}`}>
              <Sides rows={rows} box={box} from={range.top} to={range.bottom} top={still.height} shift={0} width={gutter} />
              <div className="sheet__cells" style={{ top: 0, left: gutter, width: still.width, bottom: 0 }}>
                <Cells {...cellProps} top={range.top} bottom={range.bottom} left={0} right={still.columns} originTop={still.height} />
                {marks(still.height, 0)}
              </div>
            </div>
            <div className="sheet__cells sheet__body">
              <Cells {...cellProps} top={range.top} bottom={range.bottom} left={range.left} right={range.right} originTop={still.height} originLeft={still.width} />
              {marks(still.height, still.width)}
            </div>
          </div>
        </div>
        {menu ? (
          <ColumnMenu
            key={menu.column}
            name={sheet.rows[rowAt(sheet, end)]?.[menu.column]?.trim() || `column ${columnName(menu.column)}`}
            sorts={menuKeys?.dates ? ['Oldest First', 'Newest First'] : menuKeys || body.slice(0, 50).every((r) => !r[menu.column] || /^[^\p{L}]*$/u.test(r[menu.column]!)) ? ['Low to High', 'High to Low'] : ['A to Z', 'Z to A']}
            x={menu.x}
            values={valuesOf(body, view, menu.column)}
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

      <div className="sheet__foot">
        {tabs}
        <span className="sheet__totals" role="status">
          {sheet.more ? <span className="sheet__more">The rest of this sheet is not shown</span> : null}
          {totals && totals.count > 0 ? (
            <>
              {totals.average ? <span>{`Average ${totals.average}`}</span> : null}
              <span>{`Count ${count.format(totals.count)}`}</span>
              {totals.sum ? <span>{`Sum ${totals.sum}`}</span> : null}
            </>
          ) : null}
        </span>
        <span className="sheet__zoom">
          <button type="button" aria-label="Zoom out" title="Zoom out (pinch, or ⌘-scroll)" disabled={zoom <= ZOOMS[0]!} onClick={() => zoomBy(-1)}>
            −
          </button>
          <button type="button" title="Back to 100%" onClick={() => setZoom(1)}>
            {Math.round(zoom * 100)}%
          </button>
          <button type="button" aria-label="Zoom in" title="Zoom in (pinch, or ⌘-scroll)" disabled={zoom >= ZOOMS.at(-1)!} onClick={() => zoomBy(1)}>
            +
          </button>
        </span>
      </div>
    </div>
  );
}

function placesOf([top, left, bottom, right]: ExcelRange, rows: Axis, columns: Axis): Box | null {
  const r = rows.span(top, bottom);
  const c = columns.span(left, right);
  return r && c ? { top: r[0], bottom: r[1], left: c[0], right: c[1] } : null;
}

/** The name of the selected cell; typing another one goes there. */
function NameBox({ name, onGo }: { name: string; onGo: (cell: [row: number, column: number]) => boolean }) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <input
      className="sheet__name"
      aria-label="Selected cell. Type a name such as C12 to go there"
      title="Type a cell, such as C12, to go there"
      value={typed ?? name}
      spellCheck={false}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setTyped(e.target.value)}
      onBlur={() => setTyped(null)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== 'Escape') return;
        e.stopPropagation();
        const cell = e.key === 'Enter' ? cellNamed(e.currentTarget.value) : null;
        if (cell && !onGo(cell)) notify('This cell is hidden or outside the sheet');
        if (e.key === 'Escape' || cell) setTyped(null);
        else e.currentTarget.select();
      }}
    />
  );
}

interface HeadsProps {
  columns: Axis;
  box: Box;
  view: TableView;
  sortable: boolean;
  /** How many columns have something in them. */
  width: number;
  onMenu: (column: number, x: number) => void;
  onFit: (place: number) => void;
  grid: React.RefObject<HTMLDivElement | null>;
  from: number;
  to: number;
  /** Where this part begins, and where it is drawn. */
  left: number;
  shift: number;
}

/** A, B, C … with a button to sort and filter. */
function Heads({ columns, box, view, sortable, width, onMenu, onFit, grid, from, to, left, shift }: HeadsProps) {
  const out: ReactNode[] = [];
  for (let c = from; c < to; c++) {
    const n = columns.at[c]!;
    const sorted = view.sort?.column === n ? (view.sort.down ? 'is-down' : 'is-up') : '';
    const active = sorted || view.only.has(n);
    out.push(
      <div key={c} role="columnheader" className={`sheet__letter ${n < width && columns.size(c) > 50 ? 'has-sort' : ''} ${c >= box.left && c <= box.right ? 'is-on' : ''} ${active ? 'is-active' : ''}`} style={{ left: columns.start[c]! - left + shift, width: columns.size(c) }}>
        {columnName(n)}
        {sortable ? (
          <button
            type="button"
            tabIndex={-1}
            className={`sheet__sort ${sorted}`}
            aria-label={`Sort or filter column ${columnName(n)}`}
            title="Sort or filter"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              const area = grid.current!.getBoundingClientRect();
              onMenu(n, Math.max(4, Math.min(e.currentTarget.parentElement!.getBoundingClientRect().left - area.left, area.width - 280)));
            }}
          />
        ) : null}
        <i data-edge={c} title="Drag to change the width; double-click to fit" onDoubleClick={() => onFit(c)} />
      </div>,
    );
  }
  return <>{out}</>;
}

function Sides({ rows, box, from, to, top, shift, width }: { rows: Axis; box: Box; from: number; to: number; top: number; shift: number; width: number }) {
  const out: ReactNode[] = [];
  for (let r = from; r < to; r++) {
    out.push(
      <div key={r} role="rowheader" className={`sheet__line ${r >= box.top && r <= box.bottom ? 'is-on' : ''}`} style={{ top: rows.start[r]! - top + shift, height: rows.size(r), width }}>
        {rows.at[r]}
      </div>,
    );
  }
  return <>{out}</>;
}

/** The selection's frame, and the cell with the focus in it. */
function Marks({ box, focus, rows, columns, top, left, single }: { box: Box; focus: Box; rows: Axis; columns: Axis; top: number; left: number; single: boolean }) {
  const place = (b: Box): CSSProperties => ({
    top: rows.start[b.top]! - top - 1,
    left: columns.start[b.left]! - left - 1,
    height: rows.start[b.bottom + 1]! - rows.start[b.top]! + 1,
    width: columns.start[b.right + 1]! - columns.start[b.left]! + 1,
  });
  if (box.bottom >= rows.count || box.right >= columns.count) return null;
  return (
    <>
      <div className={`sheet__selected ${single ? '' : 'is-many'}`} style={place(box)} />
      {single ? null : <div className="sheet__focus" style={place(focus)} />}
    </>
  );
}

interface CellsProps {
  sheet: ExcelSheet;
  rows: Axis;
  columns: Axis;
  styles: readonly CSSProperties[];
  merged: readonly ExcelRange[];
  marked: ReadonlySet<number>;
  links: ReadonlyMap<number, string>;
  zoom: number;
  top: number;
  bottom: number;
  left: number;
  right: number;
  /** Where this part of the sheet begins, in pixels. */
  originTop?: number;
  originLeft?: number;
}

/** Text that runs on over other cells, without the colours of its own. */
const RUNS_ON: CSSProperties = { zIndex: 1, background: 'none', borderColor: 'transparent' };

/** The cells of one part of the sheet: only those in sight, and only those with something in them. */
const Cells = memo(function Cells({ sheet, rows, columns, styles, merged, marked, links, zoom, top, bottom, left, right, originTop = 0, originLeft = 0 }: CellsProps) {
  if (top >= bottom || left >= right) return null;
  const out: ReactNode[] = [];
  const [x0, y0] = [columns.start[left]! - originLeft, rows.start[top]! - originTop];
  const [wide, high] = [columns.start[right]! - columns.start[left]!, rows.start[bottom]! - rows.start[top]!];
  if (!sheet.noGrid) {
    for (let r = top; r < bottom; r++) out.push(<i key={`r${r}`} className="sheet__across" style={{ top: rows.start[r + 1]! - originTop - 1, left: x0, width: wide }} />);
    for (let c = left; c < right; c++) out.push(<i key={`c${c}`} className="sheet__down" style={{ left: columns.start[c + 1]! - originLeft - 1, top: y0, height: high }} />);
  }

  const covered = new Set<number>();
  const inMerge = (line: number, column: number): boolean => merged.some(([t, l, b, e]) => line >= t && line <= b && column >= l && column <= e);
  const cell = (r: number, c: number, r2: number, c2: number, i: number, joined: boolean): void => {
    const [line, column] = [rows.at[r]!, columns.at[c]!];
    const text = i < 0 ? '' : (sheet.rows[i]![column] ?? '');
    const id = i < 0 ? 0 : (sheet.styles[i]![column] ?? 0);
    if (!text && !joined && id === 0) return;
    const before = c < left && !joined;
    const look = sheet.looks[id]!;
    let width = columns.start[c2 + 1]! - columns.start[c]!;
    let spills = false;
    /** Over cells with colours or borders, which stay in sight behind the text. */
    let clear = !!look.fill || !!look.edges;
    if (text && !joined && !look.wrap && !look.across && text.length * fontPx(look) * 0.4 * zoom > width) {
      // Text runs on over empty cells, as in Excel.
      const needed = widthOf(text.slice(0, 400), look) * zoom + 12;
      for (let n = c + 1; width < needed && n < columns.count; n++) {
        const next = columns.at[n]!;
        if (sheet.rows[i]![next] || covered.has(keyOf(line, next)) || (n >= right && inMerge(line, next))) break;
        const over = sheet.looks[sheet.styles[i]![next] ?? 0]!;
        if (over.fill || over.edges) clear = true;
        width += columns.size(n);
        spills = true;
      }
    }
    if (before && columns.start[c]! + width <= columns.start[left]!) return;
    const key = keyOf(line, column);
    const has = look.edges ? 1 : 0;
    const height = rows.start[r2 + 1]! - rows.start[r]!;
    const own = columns.start[c2 + 1]! - columns.start[c]!;
    if (spills && clear) {
      out.push(<div key={-key} className="sheet__cell" style={{ ...styles[id], top: rows.start[r]! - originTop - has, left: columns.start[c]! - originLeft - has, width: own + has, height: height + has }} />);
    }
    out.push(
      <div
        key={key}
        role="gridcell"
        className={`sheet__cell ${look.wrap ? 'is-wrapped' : ''} ${joined || (spills && !clear) ? 'is-over' : ''} ${links.has(key) ? 'is-link' : ''} ${marked.has(key) ? 'is-found' : ''}`}
        style={{ ...styles[id], top: rows.start[r]! - originTop - has, left: columns.start[c]! - originLeft - has, width: width + has, height: height + has, ...(spills && clear ? RUNS_ON : null) }}
        // What does not fit can be read without selecting it.
        title={text.length > 5 && !spills && (look.wrap ? text.length * fontPx(look) * 0.5 * zoom * 18 > width * height : text.length * fontPx(look) * 0.5 * zoom > width) ? text : undefined}
      >
        {text ? <span>{text}</span> : null}
      </div>,
    );
  };
  for (const m of merged) {
    // (Quickly past those out of sight; a sheet can have thousands.)
    const b = placesOf(m, rows, columns);
    if (!b || b.top >= bottom || b.bottom < top || b.left >= right || b.right < left) continue;
    for (let r = Math.max(top, b.top); r <= Math.min(bottom - 1, b.bottom); r++) for (let c = Math.max(left, b.left); c <= Math.min(right - 1, b.right); c++) covered.add(keyOf(rows.at[r]!, columns.at[c]!));
    cell(b.top, b.left, b.bottom, b.right, rowAt(sheet, m[0]), true);
  }
  for (let r = top; r < bottom; r++) {
    const i = rowAt(sheet, rows.at[r]!);
    if (i < 0) continue;
    // The text of the last filled cell before this part may run on into it.
    for (let c = left - 1; c >= 0 && left - c < 40; c--) {
      if (!sheet.rows[i]![columns.at[c]!]) continue;
      if (!inMerge(rows.at[r]!, columns.at[c]!)) cell(r, c, r, c, i, false);
      break;
    }
    for (let c = left; c < right; c++) if (!covered.has(keyOf(rows.at[r]!, columns.at[c]!))) cell(r, c, r, c, i, false);
  }
  return <>{out}</>;
});

import { arrange, isPlain, numberOf, plainView, valuesOf, type TableView } from './tableRows';

/** Smaller tables are read at a glance. */
const MIN_ROWS = 6;
/** Values listed at once in a column's menu; typing narrows them. */
const MAX_VALUES = 200;
const MARK = 'md-filterable';

/**
 * Marks the tables that can be filtered: a header row, enough rows, and the same cells in each.
 * All a table costs until it is used.
 */
export function markTables(page: ParentNode): void {
  for (const table of page.querySelectorAll('table')) {
    const heads = table.tHead?.rows[0]?.cells;
    const rows = table.tBodies[0]?.rows;
    if (!heads || !rows || table.tBodies.length > 1 || rows.length < MIN_ROWS || table.classList.contains('md-meta')) continue;
    if (table.caption || table.querySelector('table, [rowspan], [colspan]')) continue;
    if ([...rows].some((r) => r.cells.length !== heads.length)) continue;
    table.classList.add(MARK);
    for (const th of heads) {
      th.tabIndex = 0;
      th.title = 'Sort or filter by this column';
    }
  }
}

/** A table's view, to be given back to the same table after a render. */
export interface SavedTable {
  /** Its column names, and which one of the tables with those names it is. */
  names: string;
  nth: number;
  view: TableView;
}

interface Used {
  view: TableView;
  /** In the file's order. */
  rows: HTMLTableRowElement[];
  text: string[][];
  input: HTMLInputElement;
  count: HTMLElement;
  saved: SavedTable;
}

const textOf = (el: Element): string => (el.textContent ?? '').replace(/\s+/g, ' ').trim();
const namesOf = (t: HTMLTableElement): string => [...(t.tHead?.rows[0]?.cells ?? [])].map(textOf).join('\n');

function make<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.className = cls;
  if (text) el.textContent = text;
  return el;
}

function button(cls: string, text: string, run: () => void): HTMLButtonElement {
  const b = make('button', cls, text);
  b.type = 'button';
  b.addEventListener('click', run);
  return b;
}

/**
 * Filtering and sorting of the preview's tables. Only what is shown changes, never the file.
 * One set of listeners for the page; a table is read the first time it is filtered or sorted.
 */
export class TableTools {
  private readonly used = new Map<HTMLTableElement, Used>();
  private readonly off = new AbortController();
  /** The Filter button at the corner of the table under the pointer. */
  private readonly opener = button('md-table-open', 'Filter', () => {
    const table = this.over;
    this.hideOpener();
    if (table) this.use(table).input.focus({ preventScroll: true });
  });
  private over: HTMLTableElement | null = null;
  private menu: { dom: HTMLElement; th: HTMLElement; off: AbortController } | null = null;

  /** `onChange`: rows were hidden, shown or moved. */
  constructor(
    private readonly host: HTMLElement,
    private readonly scroller: HTMLElement,
    private readonly onChange: () => void,
  ) {
    const signal = this.off.signal;
    this.opener.title = 'Filter this table';
    scroller.addEventListener('pointerover', (e) => this.onOver(e), { signal, passive: true });
    host.addEventListener('pointerleave', () => this.hideOpener(), { signal, passive: true });
    scroller.addEventListener('click', (e) => {
      const th = this.headOf(e.target);
      // Selecting a heading's text is no click on it.
      if (th && window.getSelection()?.isCollapsed !== false) this.openMenu(th);
    }, { signal });
    scroller.addEventListener('keydown', (e) => {
      const th = e.target instanceof Element && e.target.matches('th') ? this.headOf(e.target) : null;
      if (!th || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      this.openMenu(th);
    }, { signal });
  }

  /** What is filtered or sorted, for the next time this file is shown. */
  save(): SavedTable[] {
    return [...this.used.values()].filter((u) => !isPlain(u.view)).map((u) => u.saved);
  }

  /** After a render: tables that were replaced get their filters back. */
  restore(saved: readonly SavedTable[] = []): void {
    const lost = [...saved];
    for (const [table, u] of this.used) {
      if (table.isConnected) continue;
      if (!isPlain(u.view)) lost.push(u.saved);
      this.used.delete(table);
      this.closeMenu();
    }
    if (this.over && !this.over.isConnected) this.hideOpener();
    if (lost.length === 0) return;
    const tables = [...this.scroller.querySelectorAll<HTMLTableElement>(`table.${MARK}`)];
    for (const s of lost) {
      const table = tables.filter((t) => namesOf(t) === s.names)[s.nth];
      if (!table || this.used.has(table)) continue;
      const u = this.use(table);
      u.view = s.view;
      u.saved.view = s.view;
      u.input.value = s.view.query;
      this.apply(table, u);
    }
  }

  destroy(): void {
    this.off.abort();
    this.closeMenu();
    this.hideOpener();
    this.used.clear();
  }

  // ---- the button --------------------------------------------------------------------------------

  private onOver(e: PointerEvent): void {
    const table = e.target instanceof Element ? e.target.closest<HTMLTableElement>(`table.${MARK}`) : null;
    if (table === this.over) return;
    this.hideOpener();
    if (!table || this.used.has(table)) return;
    this.over = table;
    const box = this.host.getBoundingClientRect();
    const at = table.getBoundingClientRect();
    const top = Math.max(at.top - 13, this.scroller.getBoundingClientRect().top + 6);
    this.opener.style.top = `${top - box.top}px`;
    this.opener.style.right = `${box.right - at.right + 12}px`;
    this.host.append(this.opener);
    this.scroller.addEventListener('scroll', this.hideOpener, { passive: true, once: true });
  }

  private readonly hideOpener = (): void => {
    if (!this.over) return;
    this.over = null;
    this.opener.remove();
    this.scroller.removeEventListener('scroll', this.hideOpener);
  };

  // ---- one table ---------------------------------------------------------------------------------

  private use(table: HTMLTableElement): Used {
    const known = this.used.get(table);
    if (known) return known;
    if (this.over === table) this.hideOpener();
    const rows = [...table.tBodies[0]!.rows];
    const view = plainView();
    const names = namesOf(table);
    const same = [...this.scroller.querySelectorAll<HTMLTableElement>(`table.${MARK}`)].filter((t) => namesOf(t) === names);
    const bar = make('div', 'md-table-bar');
    const input = make('input', 'md-table-bar__input');
    input.type = 'text';
    input.placeholder = 'Filter rows';
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', 'Filter rows');
    const count = make('span', 'md-table-bar__count');
    count.setAttribute('aria-live', 'polite');
    const clear = button('md-table-bar__clear', 'Clear', () => this.reset(table));
    clear.title = 'Show all rows in the file’s order';
    bar.append(input, count, clear);
    const u: Used = { view, rows, text: rows.map((r) => [...r.cells].map(textOf)), input, count, saved: { names, nth: same.indexOf(table), view } };
    input.addEventListener('input', () => {
      u.view.query = input.value;
      this.apply(table, u);
    });
    input.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (!input.value) {
        if (isPlain(u.view)) this.reset(table);
        return;
      }
      input.value = '';
      u.view.query = '';
      this.apply(table, u);
    });
    // The columns keep their widths while rows come and go.
    for (const th of table.tHead!.rows[0]!.cells) th.style.minWidth = `${Math.floor(th.getBoundingClientRect().width)}px`;
    table.createCaption().append(bar);
    table.classList.add('is-used');
    this.used.set(table, u);
    this.apply(table, u);
    return u;
  }

  private apply(table: HTMLTableElement, u: Used): void {
    const order = arrange(u.text, u.view);
    const shown = new Set(order);
    const body = table.tBodies[0]!;
    u.rows.forEach((r, i) => {
      if (r.hidden === shown.has(i)) r.hidden = !r.hidden;
    });
    order.forEach((i, at) => {
      const c = u.rows[i]!.classList;
      c.toggle('is-even', at % 2 === 1);
      c.toggle('is-last', at === order.length - 1);
    });
    const inFile = u.rows.map((_, i) => i);
    const wanted = u.view.sort ? [...order, ...inFile.filter((i) => !shown.has(i))] : inFile;
    // Moved only when the order differs: a filter alone moves nothing.
    if (wanted.some((i, at) => body.rows[at] !== u.rows[i])) body.append(...wanted.map((i) => u.rows[i]!));
    u.count.textContent = order.length === u.rows.length ? `${u.rows.length} rows` : `${order.length} of ${u.rows.length} rows`;
    [...table.tHead!.rows[0]!.cells].forEach((th, column) => {
      const sort = u.view.sort?.column === column ? (u.view.sort.down ? 'descending' : 'ascending') : null;
      if (sort) th.setAttribute('aria-sort', sort);
      else th.removeAttribute('aria-sort');
      th.classList.toggle('is-filtered', u.view.only.has(column));
    });
    this.onChange();
  }

  /** The table as it is in the file. */
  private reset(table: HTMLTableElement): void {
    const u = this.used.get(table);
    if (!u) return;
    this.closeMenu();
    u.view.query = '';
    u.view.only.clear();
    u.view.sort = null;
    this.apply(table, u);
    table.deleteCaption();
    table.classList.remove('is-used');
    for (const r of u.rows) r.classList.remove('is-even', 'is-last');
    for (const th of table.tHead!.rows[0]!.cells) th.style.minWidth = '';
    this.used.delete(table);
    this.onChange();
  }

  // ---- a column's menu ---------------------------------------------------------------------------

  private headOf(target: EventTarget | null): HTMLTableCellElement | null {
    if (!(target instanceof Element) || target.closest('a, button, input')) return null;
    return target.closest<HTMLTableCellElement>(`table.${MARK} > thead th`);
  }

  private closeMenu(): void {
    const m = this.menu;
    if (!m) return;
    this.menu = null;
    m.off.abort();
    const inside = m.dom.contains(document.activeElement);
    m.dom.remove();
    m.th.classList.remove('is-open');
    if (inside && m.th.isConnected) m.th.focus({ preventScroll: true });
  }

  private openMenu(th: HTMLTableCellElement): void {
    const again = this.menu?.th === th;
    this.closeMenu();
    if (again) return;
    const table = th.closest('table')!;
    const column = th.cellIndex;
    const u = this.use(table);
    const name = textOf(th) || `Column ${column + 1}`;
    const dom = make('div', 'md-table-menu');
    dom.setAttribute('role', 'dialog');
    dom.setAttribute('aria-label', `Sort and filter: ${name}`);

    const sorts = make('div', 'md-table-menu__sorts');
    const sortBtns = [false, true].map((down) => {
      const b: HTMLButtonElement = button(`md-table-menu__sort ${down ? 'is-down' : 'is-up'}`, down ? 'Z to A' : 'A to Z', () => {
        const s = u.view.sort;
        u.view.sort = s?.column === column && s.down === down ? null : { column, down };
        this.apply(table, u);
        press();
      });
      return b;
    });
    if (u.text.every((r) => !r[column] || !Number.isNaN(numberOf(r[column])))) {
      sortBtns[0]!.textContent = 'Low to high';
      sortBtns[1]!.textContent = 'High to low';
    }
    const press = (): void => sortBtns.forEach((b, i) => b.setAttribute('aria-pressed', String(u.view.sort?.column === column && u.view.sort.down === (i === 1))));
    press();
    sorts.append(...sortBtns);

    const find = make('input', 'md-table-menu__find');
    find.type = 'text';
    find.placeholder = 'Find a value';
    find.spellcheck = false;
    find.setAttribute('aria-label', 'Find a value');
    const list = make('div', 'md-table-menu__list');
    const all = valuesOf(u.text, u.view, column);
    const fill = (): void => {
      const q = find.value.trim().toLowerCase();
      const some = q ? all.filter((v) => v.value.toLowerCase().includes(q)) : all;
      const chosen = u.view.only.get(column);
      list.replaceChildren(
        ...some.slice(0, MAX_VALUES).map(({ value, count }) => {
          const row = make('label', 'md-table-menu__value');
          const box = make('input', '');
          box.type = 'checkbox';
          box.checked = chosen?.has(value) ?? false;
          box.addEventListener('change', () => {
            const set = u.view.only.get(column) ?? new Set<string>();
            if (box.checked) set.add(value);
            else set.delete(value);
            // None ticked: all of them.
            if (set.size > 0) u.view.only.set(column, set);
            else u.view.only.delete(column);
            this.apply(table, u);
            showAll.disabled = set.size === 0;
          });
          row.title = value;
          row.append(box, make('span', 'md-table-menu__text', value || '(empty)'), make('span', 'md-table-menu__count', String(count)));
          return row;
        }),
      );
      if (some.length === 0) list.append(make('p', 'md-table-menu__note', 'No such value'));
      if (some.length > MAX_VALUES) list.append(make('p', 'md-table-menu__note', `${some.length - MAX_VALUES} more: type to find them`));
    };
    find.addEventListener('input', fill);
    const showAll = button('md-table-menu__all', 'Show all', () => {
      u.view.only.delete(column);
      this.apply(table, u);
      showAll.disabled = true;
      fill();
    });
    showAll.disabled = !u.view.only.has(column);
    const title = make('div', 'md-table-menu__title');
    title.append(make('span', '', 'Show only'), showAll);
    fill();
    dom.append(sorts, title, ...(all.length > 8 ? [find] : []), list);

    // Under its heading, inside the preview.
    const host = this.host.getBoundingClientRect();
    const at = th.getBoundingClientRect();
    this.host.append(dom);
    const left = Math.min(Math.max(at.left, this.scroller.getBoundingClientRect().left + 8), host.right - dom.offsetWidth - 16);
    const below = host.bottom - at.bottom - 16;
    dom.style.left = `${left - host.left}px`;
    if (below < 220 && at.top - host.top > below) {
      dom.style.bottom = `${host.bottom - at.top + 4}px`;
      dom.style.maxHeight = `${Math.min(380, at.top - host.top - 12)}px`;
    } else {
      dom.style.top = `${at.bottom - host.top + 4}px`;
      dom.style.maxHeight = `${Math.min(380, below)}px`;
    }
    th.classList.add('is-open');

    const off = new AbortController();
    const { signal } = off;
    this.menu = { dom, th, off };
    document.addEventListener('pointerdown', (e) => {
      const t = e.target;
      if (t instanceof Node && !dom.contains(t) && !th.contains(t)) this.closeMenu();
    }, { signal, capture: true });
    dom.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      this.closeMenu();
    }, { signal });
    // The page scrolled by the reader, not by rows that went away under it.
    this.scroller.addEventListener('wheel', () => this.closeMenu(), { signal, passive: true });
    window.addEventListener('resize', () => this.closeMenu(), { signal });
    (all.length > 8 ? find : sortBtns[0]!).focus({ preventScroll: true });
  }
}

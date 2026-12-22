// The editor's ⌘F find / replace, laid out like VS Code's find widget: a compact box floating at the
// top right of the editor (the text does not move), the match options inside the input, a
// "3 of 12" count, previous / next, and a replace row behind a toggle. It is a CodeMirror search
// panel (`createPanel`), so the search state, highlighting, keymap and commands are CodeMirror's own.
import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  openSearchPanel,
  replaceAll,
  replaceNext,
  search,
  searchPanelOpen,
  SearchQuery,
  setSearchQuery,
} from '@codemirror/search';
import { EditorSelection, Prec, type Extension } from '@codemirror/state';
import { EditorView, keymap, runScopeHandlers, type Panel, type ViewUpdate } from '@codemirror/view';

/** Counting stops here; the count then reads "999+". */
export const COUNT_LIMIT = 999;

type Option = 'caseSensitive' | 'wholeWord' | 'regexp';

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

function iconButton(cls: string, label: string, title: string, run: () => void): HTMLButtonElement {
  const b = el('button', { type: 'button', class: `fw-btn ${cls}`, 'aria-label': label, title });
  b.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the input
  b.addEventListener('click', run);
  return b;
}

/** Which match is current ("3 of 12"), counting at most COUNT_LIMIT matches. */
export function countMatches(view: EditorView, query: SearchQuery): { index: number; total: number; capped: boolean } {
  if (!query.valid) return { index: 0, total: 0, capped: false };
  const sel = view.state.selection.main;
  let total = 0;
  let index = 0;
  const cursor = query.getCursor(view.state);
  for (let next = cursor.next(); !next.done; next = cursor.next()) {
    total++;
    if (next.value.from === sel.from && next.value.to === sel.to) index = total;
    if (total >= COUNT_LIMIT) return { index, total, capped: true };
  }
  return { index, total, capped: false };
}

class FindWidget implements Panel {
  readonly dom: HTMLElement;
  readonly top = true;
  private query: SearchQuery;
  private readonly find: HTMLInputElement;
  private readonly replace: HTMLInputElement;
  private readonly count: HTMLElement;
  private readonly toggle: HTMLButtonElement;
  private readonly options: Record<Option, HTMLButtonElement>;
  private readonly replaceRow: HTMLElement;
  private readonly nav: HTMLButtonElement[];
  private readonly replaceButtons: HTMLButtonElement[];
  private countTimer = 0;

  constructor(private readonly view: EditorView) {
    this.query = getSearchQuery(view.state);
    const readOnly = view.state.readOnly;

    this.find = el('input', {
      class: 'fw-input',
      type: 'text',
      placeholder: 'Find',
      'aria-label': 'Find',
      'main-field': 'true',
      spellcheck: 'false',
      autocomplete: 'off',
    });
    this.find.value = this.query.search;
    this.find.addEventListener('input', () => this.commit(true));

    const option = (key: Option, text: string, label: string, keys: string): HTMLButtonElement => {
      const b = iconButton(`fw-opt fw-opt--${key}`, label, `${label} (${keys})`, () => this.flip(key));
      b.textContent = text;
      b.setAttribute('aria-pressed', String(this.query[key]));
      return b;
    };
    this.options = {
      caseSensitive: option('caseSensitive', 'Aa', 'Match Case', '⌥⌘C'),
      wholeWord: option('wholeWord', 'ab', 'Match Whole Word', '⌥⌘W'),
      regexp: option('regexp', '.*', 'Use Regular Expression', '⌥⌘R'),
    };
    const findField = el(
      'div',
      { class: 'fw-field' },
      this.find,
      el('div', { class: 'fw-opts' }, this.options.caseSensitive, this.options.wholeWord, this.options.regexp),
    );

    this.count = el('span', { class: 'fw-count', 'aria-live': 'polite' });
    this.nav = [
      iconButton('fw-prev', 'Previous Match', 'Previous Match (⇧Enter)', () => this.go(false)),
      iconButton('fw-next', 'Next Match', 'Next Match (Enter)', () => this.go(true)),
    ];
    const close = iconButton('fw-close', 'Close', 'Close (Escape)', () => this.close());

    this.replace = el('input', {
      class: 'fw-input',
      type: 'text',
      placeholder: 'Replace',
      'aria-label': 'Replace',
      spellcheck: 'false',
      autocomplete: 'off',
    });
    this.replace.value = this.query.replace;
    this.replace.addEventListener('input', () => this.commit(false));
    this.replaceButtons = [
      iconButton('fw-replace', 'Replace', 'Replace (Enter)', () => this.replaceOne()),
      iconButton('fw-replace-all', 'Replace All', 'Replace All (⌘Enter)', () => this.replaceEvery()),
    ];
    this.replaceRow = el(
      'div',
      { class: 'fw-row fw-row--replace' },
      el('div', { class: 'fw-field' }, this.replace),
      ...this.replaceButtons,
    );

    this.toggle = iconButton('fw-toggle', 'Toggle Replace', 'Toggle Replace (⌥⌘F)', () =>
      this.showReplace(!this.dom.classList.contains('is-replacing'), true),
    );
    this.toggle.setAttribute('aria-expanded', 'false');

    this.dom = el(
      'div',
      { class: 'find-widget', role: 'search', 'aria-label': 'Find and replace' },
      this.toggle,
      el(
        'div',
        { class: 'fw-rows' },
        el('div', { class: 'fw-row' }, findField, this.count, ...this.nav, close),
        this.replaceRow,
      ),
    );
    if (readOnly) this.dom.classList.add('is-readonly');
    this.dom.addEventListener('keydown', (e) => this.onKey(e));
    if (pendingReplace.has(view)) {
      pendingReplace.delete(view);
      this.showReplace(true, false);
    }
    this.refresh();
  }

  mount(): void {
    this.find.select();
    this.scheduleCount();
  }

  update(update: ViewUpdate): void {
    for (const tr of update.transactions) {
      for (const effect of tr.effects) {
        if (effect.is(setSearchQuery) && !effect.value.eq(this.query)) {
          this.query = effect.value;
          this.find.value = this.query.search;
          this.replace.value = this.query.replace;
          this.refresh();
        }
      }
    }
    if (update.docChanged || update.selectionSet || update.transactions.some((t) => t.effects.length)) {
      this.scheduleCount();
    }
  }

  destroy(): void {
    window.clearTimeout(this.countTimer);
  }

  /** Opens (or closes) the replace row; `focus` moves the caret into it. */
  showReplace(on: boolean, focus: boolean): void {
    if (this.view.state.readOnly) on = false;
    this.dom.classList.toggle('is-replacing', on);
    this.toggle.setAttribute('aria-expanded', String(on));
    if (on && focus) this.replace.select();
    else if (!on && focus) this.find.focus();
  }

  private setQuery(patch: Partial<Record<Option, boolean>> & { search?: string; replace?: string }): void {
    const q = this.query;
    this.query = new SearchQuery({
      search: patch.search ?? q.search,
      replace: patch.replace ?? q.replace,
      caseSensitive: patch.caseSensitive ?? q.caseSensitive,
      wholeWord: patch.wholeWord ?? q.wholeWord,
      regexp: patch.regexp ?? q.regexp,
      literal: q.literal,
    });
    this.view.dispatch({ effects: setSearchQuery.of(this.query) });
    this.refresh();
  }

  /** Typing in Find jumps to the first match from the caret, as VS Code does. */
  private commit(fromFind: boolean): void {
    this.setQuery({ search: this.find.value, replace: this.replace.value });
    if (fromFind) this.revealFromCaret();
  }

  private flip(key: Option): void {
    this.setQuery({ [key]: !this.query[key] });
    this.revealFromCaret();
  }

  private revealFromCaret(): void {
    const q = this.query;
    if (!q.valid) return;
    const start = this.view.state.selection.main.from;
    let cursor = q.getCursor(this.view.state, start);
    let hit = cursor.next();
    if (hit.done) {
      cursor = q.getCursor(this.view.state, 0, start);
      hit = cursor.next();
    }
    if (hit.done) return;
    const { from, to } = hit.value;
    this.view.dispatch({
      selection: EditorSelection.single(from, to),
      effects: EditorView.scrollIntoView(from, { y: 'center' }),
      userEvent: 'select.search',
    });
  }

  private go(forward: boolean): void {
    if (!this.query.valid) return;
    (forward ? findNext : findPrevious)(this.view);
  }

  private replaceOne(): void {
    if (this.query.valid) replaceNext(this.view);
  }

  private replaceEvery(): void {
    if (this.query.valid) replaceAll(this.view);
  }

  private close(): void {
    closeSearchPanel(this.view);
    this.view.focus();
  }

  private onKey(e: KeyboardEvent): void {
    const mod = e.metaKey || e.ctrlKey;
    const inReplace = e.target === this.replace;
    let handled = true;
    if (e.key === 'Escape') this.close();
    else if (e.key === 'Enter' && inReplace && mod) this.replaceEvery();
    else if (e.key === 'Enter' && inReplace) this.replaceOne();
    else if (e.key === 'Enter') this.go(!e.shiftKey);
    else if (e.altKey && mod && e.code === 'KeyC') this.flip('caseSensitive');
    else if (e.altKey && mod && e.code === 'KeyW') this.flip('wholeWord');
    else if (e.altKey && mod && e.code === 'KeyR') this.flip('regexp');
    else if (e.altKey && mod && e.code === 'KeyF') this.showReplace(!this.dom.classList.contains('is-replacing'), true);
    else handled = runScopeHandlers(this.view, e, 'search-panel');
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  private refresh(): void {
    for (const key of Object.keys(this.options) as Option[]) {
      this.options[key].setAttribute('aria-pressed', String(this.query[key]));
    }
    const invalid = this.query.search !== '' && !this.query.valid;
    this.find.classList.toggle('is-invalid', invalid);
    this.find.title = invalid ? 'Invalid regular expression' : '';
    this.scheduleCount();
  }

  /** Counting walks the document, so it waits for a pause in typing. */
  private scheduleCount(): void {
    window.clearTimeout(this.countTimer);
    this.countTimer = window.setTimeout(() => this.renderCount(), 60);
  }

  private renderCount(): void {
    const q = this.query;
    if (q.search === '') {
      this.count.textContent = 'No results';
      this.dom.classList.remove('has-none');
      this.setNav(false);
      return;
    }
    const { index, total, capped } = countMatches(this.view, q);
    const of = capped ? `${COUNT_LIMIT}+` : String(total);
    this.count.textContent = total === 0 ? 'No results' : index ? `${index} of ${of}` : `? of ${of}`;
    this.dom.classList.toggle('has-none', total === 0);
    this.setNav(total > 0);
  }

  private setNav(on: boolean): void {
    for (const b of [...this.nav, ...this.replaceButtons]) b.disabled = !on;
  }
}

/** Views whose next panel should open with the replace row showing. */
const pendingReplace = new WeakSet<EditorView>();

/** ⌥⌘F: find and replace (opens the widget with the replace row). */
function openReplace(view: EditorView): boolean {
  if (view.state.readOnly) return openSearchPanel(view);
  if (searchPanelOpen(view.state)) {
    const dom = view.dom.querySelector('.find-widget');
    const panel = dom ? widgets.get(dom) : undefined;
    panel?.showReplace(true, true);
    return true;
  }
  pendingReplace.add(view);
  return openSearchPanel(view);
}

const widgets = new WeakMap<Element, FindWidget>();

/** Search state + the VS Code-style widget + ⌥⌘F. Add `searchKeymap` alongside, as before. */
export function findWidget(): Extension {
  return [
    search({
      top: true,
      createPanel: (view) => {
        const w = new FindWidget(view);
        widgets.set(w.dom, w);
        return w;
      },
      scrollToMatch: (range) => EditorView.scrollIntoView(range, { y: 'center' }),
    }),
    Prec.high(keymap.of([{ key: 'Mod-Alt-f', run: openReplace, scope: 'editor search-panel' }])),
  ];
}

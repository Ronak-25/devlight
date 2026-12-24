import { findText, MATCH_LIMIT, type Match } from './findText';

const ALL = 'md-find';
const CURRENT = 'md-find-current';
const TYPING_MS = 80;

function button(cls: string, label: string, title: string, run: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `fw-btn ${cls}`;
  b.title = title;
  b.setAttribute('aria-label', label);
  b.addEventListener('mousedown', (e) => e.preventDefault()); // keep the caret in the field
  b.addEventListener('click', run);
  return b;
}

/**
 * ⌘F in the Markdown preview: the editor's find box over the rendered page. Matches are painted
 * with CSS highlights, which add nothing to the page; where the WebView has none (macOS before
 * 14.2), the current match is selected instead.
 */
export class PreviewFind {
  private readonly dom = document.createElement('div');
  private readonly input = document.createElement('input');
  private readonly count = document.createElement('span');
  private readonly caseBtn: HTMLButtonElement;
  private readonly nav: HTMLButtonElement[];
  private matches: Match[] = [];
  private at = -1;
  private matchCase = false;
  private timer = 0;
  /** Where the reader was when the box opened: typing finds the first match from there. */
  private from = 0;

  constructor(
    private readonly host: HTMLElement,
    private readonly scroller: HTMLElement,
    private readonly onClose: () => void,
  ) {
    this.input.className = 'fw-input';
    this.input.type = 'text';
    this.input.placeholder = 'Find in preview';
    this.input.spellcheck = false;
    this.input.autocomplete = 'off';
    this.input.setAttribute('aria-label', 'Find in preview');
    this.input.addEventListener('input', () => {
      window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.search(true), TYPING_MS);
    });
    this.caseBtn = button('fw-opt fw-opt--caseSensitive', 'Match Case', 'Match Case (⌥⌘C)', () => this.flipCase());
    this.caseBtn.textContent = 'Aa';
    this.caseBtn.setAttribute('aria-pressed', 'false');
    this.count.className = 'fw-count';
    this.count.setAttribute('aria-live', 'polite');
    this.nav = [
      button('fw-prev', 'Previous Match', 'Previous Match (⇧Enter)', () => this.go(-1)),
      button('fw-next', 'Next Match', 'Next Match (Enter)', () => this.go(1)),
    ];
    const field = document.createElement('div');
    field.className = 'fw-field';
    const options = document.createElement('div');
    options.className = 'fw-opts';
    options.append(this.caseBtn);
    field.append(this.input, options);
    const row = document.createElement('div');
    row.className = 'fw-row';
    row.append(field, this.count, ...this.nav, button('fw-close', 'Close', 'Close (Escape)', () => this.close()));
    this.dom.className = 'find-widget find-widget--preview';
    this.dom.setAttribute('role', 'search');
    this.dom.setAttribute('aria-label', 'Find in preview');
    this.dom.append(row);
    this.dom.addEventListener('keydown', (e) => this.onKey(e));
    this.from = scroller.scrollTop;
    host.append(this.dom);
    host.classList.add('find-open');
    this.show();
  }

  /** Puts the caret in the box, with what is selected on the page as the text to find. */
  open(): void {
    const sel = window.getSelection();
    const picked = sel && !sel.isCollapsed && this.scroller.contains(sel.anchorNode) ? sel.toString().trim() : '';
    if (picked && picked.length < 200 && !picked.includes('\n')) {
      this.input.value = picked;
      this.from = this.scroller.scrollTop;
      this.search(true);
    }
    this.input.focus({ preventScroll: true });
    this.input.select();
  }

  /** The page changed under the matches (an edit, code that got its colours): find them again. */
  refresh(): void {
    if (!this.input.value) return;
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.search(false), TYPING_MS);
  }

  destroy(): void {
    window.clearTimeout(this.timer);
    this.paint([], -1);
    this.dom.remove();
    this.host.classList.remove('find-open');
  }

  private close(): void {
    this.onClose();
    this.scroller.focus({ preventScroll: true });
  }

  private flipCase(): void {
    this.matchCase = !this.matchCase;
    this.caseBtn.setAttribute('aria-pressed', String(this.matchCase));
    this.search(true);
  }

  private onKey(e: KeyboardEvent): void {
    const mod = e.metaKey || e.ctrlKey;
    if (e.key === 'Escape') this.close();
    else if (e.key === 'Enter' && e.target === this.input) this.go(e.shiftKey ? -1 : 1);
    else if (mod && e.code === 'KeyG') this.go(e.shiftKey ? -1 : 1);
    else if (mod && e.altKey && e.code === 'KeyC') this.flipCase();
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  private search(jump: boolean): void {
    window.clearTimeout(this.timer);
    this.timer = 0;
    this.matches = findText(this.scroller, this.input.value, this.matchCase);
    if (jump) {
      const top = this.scroller.getBoundingClientRect().top - this.scroller.scrollTop + this.from;
      this.at = this.firstBelow(top);
    } else this.at = Math.min(this.at, this.matches.length - 1);
    this.show();
    if (jump) this.reveal();
  }

  /** Matches are in page order, so the first one below a line is found by halving. */
  private firstBelow(top: number): number {
    if (this.matches.length === 0) return -1;
    let low = 0;
    let high = this.matches.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.rangeOf(this.matches[mid]!).getBoundingClientRect().bottom < top) low = mid + 1;
      else high = mid;
    }
    return low === this.matches.length ? 0 : low;
  }

  private go(step: number): void {
    // Enter right after typing, before the pause that starts the search.
    if (this.timer) {
      this.search(true);
      return;
    }
    const n = this.matches.length;
    if (n === 0) return;
    this.at = (this.at + step + n) % n;
    this.show();
    this.reveal();
  }

  private rangeOf(m: Match): Range {
    const r = document.createRange();
    r.setStart(m.startContainer, m.startOffset);
    r.setEnd(m.endContainer, m.endOffset);
    return r;
  }

  private reveal(): void {
    const m = this.matches[this.at];
    const el = m?.startContainer.parentElement;
    if (!m || !el) return;
    for (let d = el.closest('details:not([open])'); d; d = d.parentElement?.closest('details:not([open])') ?? null) d.setAttribute('open', '');
    const range = this.rangeOf(m);
    const s = this.scroller;
    const box = s.getBoundingClientRect();
    const at = range.getBoundingClientRect();
    // Clear of the find box at the top.
    if (at.top < box.top + 56 || at.bottom > box.top + s.clientHeight - 24) s.scrollTop += at.top - box.top - s.clientHeight / 3;
    // A long code line or a wide table scrolls on its own.
    for (let p = el; p !== s && p.parentElement; p = p.parentElement) {
      if (p.scrollWidth <= p.clientWidth + 1) continue;
      const own = p.getBoundingClientRect();
      if (at.left < own.left || at.right > own.right) p.scrollLeft += at.left - own.left - p.clientWidth / 3;
      break;
    }
    if (!('highlights' in CSS)) {
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    }
  }

  private show(): void {
    const n = this.matches.length;
    const of = n >= MATCH_LIMIT ? `${MATCH_LIMIT}+` : String(n);
    this.count.textContent = n === 0 ? 'No results' : `${this.at + 1} of ${of}`;
    this.dom.classList.toggle('has-none', n === 0 && this.input.value.trim() !== '');
    for (const b of this.nav) b.disabled = n === 0;
    this.paint(this.matches, this.at);
  }

  private paint(matches: readonly Match[], at: number): void {
    if (!('highlights' in CSS)) return;
    if (matches.length === 0) {
      CSS.highlights.delete(ALL);
      CSS.highlights.delete(CURRENT);
      return;
    }
    // Static ranges: live ones would be kept up to date on every change of the page.
    const all = new Highlight(...matches.map((m) => new StaticRange(m)));
    CSS.highlights.set(ALL, all);
    const current = matches[at];
    if (current) {
      const one = new Highlight(new StaticRange(current));
      one.priority = 1;
      CSS.highlights.set(CURRENT, one);
    } else CSS.highlights.delete(CURRENT);
  }
}

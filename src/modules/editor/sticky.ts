/**
 * The function and class the first visible line is in stay at the top while scrolling. Worked out
 * from the syntax tree there already is, at most once per frame, and only when another line
 * comes to the top.
 */
import { highlightingFor, syntaxTree } from '@codemirror/language';
import type { EditorState, Extension, Line } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { highlightTree } from '@lezer/highlight';
import { symbolsAround } from '../palette/symbols';

const MAX_LINES = 3;

/** The lines to keep for a first visible line: of what it is inside, outermost first. */
export function stickyLines(state: EditorState, lineAt: (index: number) => number): Line[] {
  const out: Line[] = [];
  let last = 0;
  // Each line kept covers one more: what is under them all counts.
  for (let i = 0; i < MAX_LINES; i++) {
    const top = state.doc.line(Math.min(lineAt(i), state.doc.lines));
    const around = symbolsAround(state, top.from).filter((s) => s.kind !== 'heading' && s.line < top.number);
    const next = around.find((s) => s.line > last);
    if (!next) break;
    last = next.line;
    out.push(state.doc.line(next.line));
  }
  return out;
}

function draw(state: EditorState, line: Line): HTMLElement {
  const el = document.createElement('span');
  el.className = 'cm-sticky__code';
  let at = line.from;
  const put = (to: number, cls: string): void => {
    if (to <= at) return;
    const text = state.sliceDoc(at, to);
    if (cls) {
      const s = el.appendChild(document.createElement('span'));
      s.className = cls;
      s.textContent = text;
    } else el.append(text);
    at = to;
  };
  highlightTree(
    syntaxTree(state),
    { style: (tags) => highlightingFor(state, tags) },
    (from, to, cls) => {
      put(Math.max(from, at), '');
      put(Math.min(to, line.to), cls);
    },
    line.from,
    line.to,
  );
  put(line.to, '');
  return el;
}

class Sticky {
  private readonly box = document.createElement('div');
  private frame = 0;
  private shown = '';
  private top = -1;
  private readonly onScroll = (): void => this.schedule(false);

  constructor(private readonly view: EditorView) {
    this.box.className = 'cm-sticky';
    this.box.setAttribute('aria-hidden', 'true');
    this.box.hidden = true;
    this.box.addEventListener('mousedown', (e) => {
      const row = (e.target as Element).closest<HTMLElement>('[data-line]');
      if (!row) return;
      e.preventDefault();
      const { from } = view.state.doc.line(Math.min(Number(row.dataset['line']), view.state.doc.lines));
      view.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: 'start', yMargin: 40 }) });
      view.focus();
    });
    view.dom.append(this.box);
    view.scrollDOM.addEventListener('scroll', this.onScroll, { passive: true });
    this.schedule(true);
  }

  update(u: ViewUpdate): void {
    if (u.docChanged || u.geometryChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) this.schedule(true);
  }

  private schedule(again: boolean): void {
    if (again) this.top = -1;
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.work();
    });
  }

  private work(): void {
    const { view } = this;
    const { scrollTop, scrollLeft } = view.scrollDOM;
    this.box.style.setProperty('--sticky-x', `${-scrollLeft}px`);
    const height = view.defaultLineHeight;
    const lineAt = (i: number): number => view.state.doc.lineAt(view.lineBlockAtHeight(scrollTop - view.documentPadding.top + i * height + 1).from).number;
    const top = scrollTop < 4 ? 0 : lineAt(0);
    if (top === this.top) return;
    this.top = top;
    const lines = top === 0 ? [] : stickyLines(view.state, lineAt);
    const key = lines.map((l) => `${l.number}:${l.text}`).join('\n');
    if (key === this.shown) return;
    this.shown = key;
    this.box.hidden = lines.length === 0;
    const all = view.dom.querySelector('.cm-gutters')?.getBoundingClientRect();
    const numbers = view.dom.querySelector('.cm-lineNumbers')?.getBoundingClientRect();
    const gutters = all?.width ?? 0;
    // Under the editor's own numbers, whatever else stands beside them.
    const after = all && numbers ? all.right - numbers.right + 3 : 0;
    this.box.replaceChildren(
      ...lines.map((l) => {
        const row = document.createElement('div');
        row.className = 'cm-sticky__line';
        row.dataset['line'] = String(l.number);
        const n = row.appendChild(document.createElement('span'));
        n.className = 'cm-sticky__number';
        n.style.width = `${gutters}px`;
        n.style.paddingRight = `${after}px`;
        n.textContent = String(l.number);
        row.append(draw(view.state, l));
        return row;
      }),
    );
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    this.view.scrollDOM.removeEventListener('scroll', this.onScroll);
    this.box.remove();
  }
}

export const stickyScroll = (): Extension => ViewPlugin.fromClass(Sticky);

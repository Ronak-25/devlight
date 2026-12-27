/** A square of the colour beside its code, in styles and pages. A click opens the Mac's colour picker. */
import { StateEffect, type EditorState, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { docLanguage } from './docLanguage';

const STYLES = new Set(['css', 'scss', 'sass', 'less', 'stylus']);
const PAGES = new Set(['html', 'vue', 'svelte']);
export const mayHaveColors = (language: string): boolean => STYLES.has(language) || PAGES.has(language);

const NAMES: Readonly<Record<string, string>> = {
  aqua: '#00ffff', black: '#000000', blue: '#0000ff', brown: '#a52a2a', coral: '#ff7f50', crimson: '#dc143c', cyan: '#00ffff', darkblue: '#00008b',
  darkgray: '#a9a9a9', darkgreen: '#006400', darkred: '#8b0000', dodgerblue: '#1e90ff', fuchsia: '#ff00ff', gold: '#ffd700', gray: '#808080', green: '#008000',
  grey: '#808080', hotpink: '#ff69b4', indigo: '#4b0082', ivory: '#fffff0', khaki: '#f0e68c', lavender: '#e6e6fa', lightblue: '#add8e6', lightgray: '#d3d3d3',
  lightgreen: '#90ee90', lime: '#00ff00', magenta: '#ff00ff', maroon: '#800000', navy: '#000080', olive: '#808000', orange: '#ffa500', orangered: '#ff4500',
  orchid: '#da70d6', pink: '#ffc0cb', plum: '#dda0dd', purple: '#800080', rebeccapurple: '#663399', red: '#ff0000', royalblue: '#4169e1', salmon: '#fa8072',
  silver: '#c0c0c0', skyblue: '#87ceeb', slategray: '#708090', steelblue: '#4682b4', tan: '#d2b48c', teal: '#008080', tomato: '#ff6347', turquoise: '#40e0d0',
  violet: '#ee82ee', wheat: '#f5deb3', white: '#ffffff', whitesmoke: '#f5f5f5', yellow: '#ffff00',
};
const COLOR = new RegExp(`#[0-9a-f]{3,8}(?![\\w-])|\\b(?:rgb|hsl)a?\\([^()]*\\)|(?<![\\w.#$@-])(?:${Object.keys(NAMES).join('|')})(?![\\w-]|\\s*:|\\()`, 'gi');
const HEX = new Set([4, 5, 7, 9]);

export interface Found {
  from: number;
  to: number;
  text: string;
}

/** The colours written in one line. */
export function colorsIn(line: string, styles: boolean): Found[] {
  const out: Found[] = [];
  for (const m of line.matchAll(COLOR)) {
    const text = m[0];
    const before = line.slice(0, m.index);
    const after = line.slice(m.index + text.length);
    if (text[0] === '#') {
      if (!HEX.has(text.length)) continue;
      // `#add` can also be the name of an element, or a place in a page.
      if (styles && /^[^;}]*\{/.test(after) && !before.includes(':')) continue;
      if (styles && /^\S*$/.test(before) && /^\s*,?\s*$/.test(after) && !before.includes(':')) continue;
      if (/\b(?:href|id|for)\s*=\s*["']?[^"'\s]*$|url\(["']?[^"')\s]*$/i.test(before)) continue;
    } else if (/^[a-z]+$/i.test(text)) {
      // A name counts only as a value: `color: red`, not `a red car`.
      const value = styles ? /[:,(]\s*(?:[^;{}]*\s)?$/.test(before) && !/^[^;]*\{/.test(after) : /[\w-]+\s*:\s*$/.test(before) && /["';]/.test(after);
      if (!value || /(?:\/\/|\/\*)/.test(before) || (before.split(/["']/).length - 1) % 2 === (styles ? 1 : 0)) continue;
    }
    out.push({ from: m.index, to: m.index + text.length, text });
  }
  return out;
}

const two = (n: number): string => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0');
const parts = (text: string): string[] => text.slice(text.indexOf('(') + 1, -1).split(/[\s,/]+/).filter(Boolean);

function fromHsl(h: number, s: number, l: number): string {
  const f = (n: number): number => {
    const k = (n + h / 30) % 12;
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return `#${two(f(0) * 255)}${two(f(8) * 255)}${two(f(4) * 255)}`;
}

function toHsl(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const [max, min] = [Math.max(r, g, b), Math.min(r, g, b)];
  const [l, d] = [(max + min) / 2, max - min];
  if (d === 0) return [0, 0, Math.round(l * 100)];
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [Math.round(h * 60), Math.round((d / (1 - Math.abs(2 * l - 1))) * 100), Math.round(l * 100)];
}

/** As `#rrggbb`, for the picker, without how see-through it is. Null: written with variables. */
export function toHex(text: string): string | null {
  const t = text.toLowerCase();
  if (NAMES[t]) return NAMES[t];
  if (t[0] === '#') return t.length < 6 ? `#${[...t.slice(1, 4)].map((c) => c + c).join('')}` : t.slice(0, 7);
  const p = parts(t);
  if (p.length < 3 || p.some((x) => !/^-?[\d.]+(%|deg)?$/.test(x))) return null;
  const n = p.map(parseFloat) as [number, number, number];
  if (t.startsWith('hsl')) return fromHsl(((n[0] % 360) + 360) % 360, n[1] / 100, n[2] / 100);
  return `#${n.slice(0, 3).map((x, i) => two(p[i]!.endsWith('%') ? x * 2.55 : x)).join('')}`;
}

/** The picked colour written as the old one was, as see-through as before. */
export function writeLike(old: string, hex: string): string {
  const t = old.toLowerCase();
  if (/^(rgb|hsl)/.test(t)) {
    const alpha = parts(old)[3];
    const hsl = t.startsWith('hsl');
    const n = hsl ? toHsl(hex).map((x, i) => (i === 0 ? String(x) : `${x}%`)) : [1, 3, 5].map((i) => String(parseInt(hex.slice(i, i + 2), 16)));
    const name = old.slice(0, old.indexOf('('));
    return old.includes(',') ? `${name}(${n.join(', ')}${alpha ? `, ${alpha}` : ''})` : `${name}(${n.join(' ')}${alpha ? ` / ${alpha}` : ''})`;
  }
  const alpha = t[0] === '#' ? (t.length === 5 ? t[4]! + t[4]! : t.length === 9 ? t.slice(7) : '') : '';
  const out = hex + alpha;
  return /[A-F]/.test(old) && old[0] === '#' ? out.toUpperCase() : out;
}

class Swatch extends WidgetType {
  constructor(readonly color: string) {
    super();
  }
  override eq(o: Swatch): boolean {
    return o.color === this.color;
  }
  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement('span');
    el.className = 'cm-swatch';
    el.style.setProperty('--swatch', this.color);
    const hex = view.state.readOnly ? null : toHex(this.color);
    if (!hex) return el;
    const input = document.createElement('input');
    input.type = 'color';
    input.value = hex;
    input.tabIndex = -1;
    input.title = 'Pick a colour';
    input.setAttribute('aria-label', `Change ${this.color}`);
    input.addEventListener('input', () => pick(view, el, input.value));
    el.append(input);
    return el;
  }
  // The square stays while its colour changes: the picker belongs to it.
  override updateDOM(el: HTMLElement): boolean {
    el.style.setProperty('--swatch', this.color);
    const input = el.querySelector('input');
    const hex = toHex(this.color);
    if (!input || !hex) return false;
    if (input !== document.activeElement) input.value = hex;
    return true;
  }
  override ignoreEvent(): boolean {
    return true;
  }
}

function pick(view: EditorView, el: HTMLElement, hex: string): void {
  if (!el.isConnected) return;
  const from = view.posAtDOM(el);
  const line = view.state.doc.lineAt(from);
  const at = colorsIn(line.text, STYLES.has(view.state.facet(docLanguage))).find((c) => line.from + c.from === from);
  if (!at) return;
  const insert = writeLike(at.text, hex);
  if (insert !== at.text) view.dispatch({ changes: { from, to: from + at.text.length, insert }, userEvent: 'input.color' });
}

function draw(view: EditorView): DecorationSet {
  const { state } = view;
  const language = state.facet(docLanguage);
  if (!mayHaveColors(language)) return Decoration.none;
  const out = [];
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = state.doc.lineAt(pos);
      // Minified: nobody reads colours there.
      if (line.length < 2000) {
        for (const c of colorsIn(line.text, STYLES.has(language))) out.push(Decoration.widget({ widget: new Swatch(c.text), side: -1 }).range(line.from + c.from));
      }
      pos = line.to + 1;
    }
  }
  return Decoration.set(out, true);
}

const language = (s: EditorState): string => s.facet(docLanguage);
export const redrawColors = StateEffect.define<null>();

export const colorSquares = (): Extension =>
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = draw(view);
      }
      update(u: ViewUpdate): void {
        if (u.docChanged || u.viewportChanged || language(u.startState) !== language(u.state)) this.decorations = draw(u.view);
      }
    },
    { decorations: (v) => v.decorations },
  );

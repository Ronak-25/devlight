/** Typing in the name of an opening tag changes its closing one too, and the other way round. */
import { syntaxTree } from '@codemirror/language';
import { EditorState, StateField, type Extension, type Transaction } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { docLanguage } from './docLanguage';

const TAGGED = new Set(['html', 'xml', 'jsx', 'tsx', 'vue', 'svelte']);
const NAMES = new Set(['TagName', 'JSXIdentifier', 'JSXBuiltin', 'JSXMemberExpression', 'JSXNamespacedName', 'ComponentName']);
const OPEN = new Set(['OpenTag', 'StartTag', 'JSXOpenTag']);
const CLOSE = new Set(['CloseTag', 'EndTag', 'JSXCloseTag']);
const NAME = /^[\w.:-]*$/;

interface Range {
  from: number;
  to: number;
}
/** The name the cursor is in, and the same name at the element's other end. */
interface Pair {
  here: Range;
  there: Range;
}

function nameIn(tag: SyntaxNode | null): Range | null {
  for (let c = tag?.firstChild ?? null; c; c = c.nextSibling) if (NAMES.has(c.name)) return { from: c.from, to: c.to };
  return null;
}

export function pairAt(state: EditorState, pos: number): Pair | null {
  for (const side of [-1, 1] as const) {
    let tag: SyntaxNode | null = syntaxTree(state).resolveInner(pos, side);
    while (tag && !OPEN.has(tag.name) && !CLOSE.has(tag.name)) tag = tag.to - tag.from > 2000 ? null : tag.parent;
    if (!tag?.parent) continue;
    const here = nameIn(tag);
    if (!here || pos < here.from || pos > here.to) continue;
    const open = OPEN.has(tag.name);
    const other = open ? tag.parent.lastChild : tag.parent.firstChild;
    const there = other && (open ? CLOSE : OPEN).has(other.name) ? nameIn(other) : null;
    if (there && state.sliceDoc(here.from, here.to) === state.sliceDoc(there.from, there.to)) return { here, there };
  }
  return null;
}

const find = (state: EditorState): Pair | null => {
  const { main, ranges } = state.selection;
  return TAGGED.has(state.facet(docLanguage)) && ranges.length === 1 && !state.readOnly ? pairAt(state, main.head) : null;
};

const field = StateField.define<Pair | null>({
  create: find,
  update(pair, tr) {
    if (!tr.docChanged && !tr.selection && tr.startState.facet(docLanguage) === tr.state.facet(docLanguage)) return pair;
    if (pair && tr.docChanged) {
      // Kept while the name is typed: empty for a moment, it is no tag to the grammar.
      const move = ({ from, to }: Range): Range => ({ from: tr.changes.mapPos(from, -1), to: tr.changes.mapPos(to, 1) });
      const next = { here: move(pair.here), there: move(pair.there) };
      const text = tr.state.sliceDoc(next.here.from, next.here.to);
      const { head } = tr.state.selection.main;
      if (NAME.test(text) && text === tr.state.sliceDoc(next.there.from, next.there.to) && head >= next.here.from && head <= next.here.to) return next;
    }
    return find(tr.state);
  },
});

function mirror(tr: Transaction): Transaction | readonly object[] {
  if (!tr.docChanged || !(tr.isUserEvent('input') || tr.isUserEvent('delete'))) return tr;
  const pair = tr.startState.field(field, false);
  if (!pair) return tr;
  let edit: { from: number; to: number; insert: string } | null = null;
  let count = 0;
  tr.changes.iterChanges((from, to, _f, _t, text) => {
    count += 1;
    edit = { from, to, insert: text.toString() };
  });
  const { from, to, insert } = (edit ?? { from: -1, to: -1, insert: '' }) as { from: number; to: number; insert: string };
  if (count !== 1 || from < pair.here.from || to > pair.here.to || !NAME.test(insert)) return tr;
  const by = pair.there.from - pair.here.from;
  // Text put right at the other name's edge goes with it, not beside it.
  const at = (pos: number): number => tr.changes.mapPos(pos, 1);
  return [tr, { changes: { from: at(from + by), to: at(to + by), insert }, sequential: true }];
}

export const linkedTags = (): Extension => [field, EditorState.transactionFilter.of(mirror)];

import { getIndentUnit } from '@codemirror/language';
import { RangeSetBuilder, type EditorState } from '@codemirror/state';
import { Decoration, ViewPlugin, type EditorView, type DecorationSet, type ViewUpdate } from '@codemirror/view';

/**
 * Indent guides: a thin line down each indent level, joining an opening `{` / `[` to its
 * closing `}` / `]` (as in Postman). Light: one class per visible line (`g1`…`g24`, the level),
 * drawn by CSS (api.scss, one colour per depth); no extra DOM. Classes, not style attributes: the app's CSP blocks those.
 */
function levelOf(state: EditorState, lineNo: number, unit: number): number {
  const text = state.doc.line(lineNo).text;
  const lead = /^[ \t]*/.exec(text)?.[0] ?? '';
  let cols = 0;
  for (const ch of lead) cols = ch === '\t' ? cols + state.tabSize - (cols % state.tabSize) : cols + 1;
  return Math.floor(cols / unit);
}

/** A blank line takes the smaller level of the lines around it, so guides do not break. */
function blankLevel(state: EditorState, lineNo: number, unit: number): number {
  const doc = state.doc;
  let up = lineNo - 1;
  while (up >= 1 && !doc.line(up).text.trim()) up--;
  let down = lineNo + 1;
  while (down <= doc.lines && !doc.line(down).text.trim()) down++;
  if (up < 1 || down > doc.lines) return 0;
  return Math.min(levelOf(state, up, unit), levelOf(state, down, unit));
}

/** Deepest level drawn (api.scss has a class for each). */
export const MAX_LEVEL = 24;

const styles = new Map<number, Decoration>();
const guideLine = (n: number): Decoration => {
  let d = styles.get(n);
  if (!d) styles.set(n, (d = Decoration.line({ class: `cm-guides g${n}` })));
  return d;
};

function build(view: EditorView): DecorationSet {
  const { state } = view;
  const unit = Math.max(1, getIndentUnit(state));
  const builder = new RangeSetBuilder<Decoration>();
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = state.doc.lineAt(pos);
      const n = line.text.trim() ? levelOf(state, line.number, unit) : blankLevel(state, line.number, unit);
      if (n > 0) builder.add(line.from, line.from, guideLine(Math.min(n, MAX_LEVEL)));
      pos = line.to + 1;
    }
  }
  return builder.finish();
}

export const indentGuides = [
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = build(view);
      }
      update(u: ViewUpdate): void {
        if (u.docChanged || u.viewportChanged) this.decorations = build(u.view);
      }
    },
    { decorations: (p) => p.decorations },
  ),
];

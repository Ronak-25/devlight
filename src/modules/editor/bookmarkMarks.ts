/** The bookmarked lines of the file shown, marked at their numbers. */
import { RangeSet, StateEffect, StateField, type Extension } from '@codemirror/state';
import { GutterMarker, gutterLineClass, ViewPlugin } from '@codemirror/view';
import { useBookmarks } from '../todos/bookmarks';
import { pathOf } from './runMarks';

class Mark extends GutterMarker {
  override elementClass = 'cm-bookmark';
}
const MARK = new Mark();
const setMarks = StateEffect.define<readonly number[]>();

const field = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(v, tr) {
    if (tr.docChanged && v.size > 0) v = v.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setMarks)) v = RangeSet.of(e.value.filter((l) => l <= tr.state.doc.lines).map((l) => MARK.range(tr.state.doc.line(l).from)));
    }
    return v;
  },
  provide: (f) => gutterLineClass.from(f),
});

const sync = ViewPlugin.define((view) => {
  let queued = false;
  let alive = true;
  const draw = (): void => {
    const path = pathOf(view);
    const lines = ((path && useBookmarks.getState().files[path]) || []).map((b) => b.line);
    const { doc } = view.state;
    const have: number[] = [];
    view.state.field(field).between(0, doc.length, (from) => void have.push(doc.lineAt(from).number));
    if (lines.join() !== have.join()) view.dispatch({ effects: setMarks.of(lines) });
  };
  // Not while the view is being updated.
  const later = (): void => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      if (alive) draw();
    });
  };
  later();
  const stop = useBookmarks.subscribe(later);
  return {
    destroy: () => {
      alive = false;
      stop();
    },
  };
});

export const bookmarkMarks = (): Extension => [field, sync];

import { useEffect, useRef } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { devliteTheme } from './theme';
import { docs, pendingFocus, pendingReveal, shown, views } from './registry';
import { focusPane, onViewTransactions, scheduleCursor } from './editorActions';
import { useEditorStore } from './editorStore';
import { TabBar } from './TabBar';
import { ConflictBanner } from './ConflictBanner';

const EMPTY_STATE = EditorState.create({
  doc: '',
  extensions: [EditorState.readOnly.of(true), EditorView.editable.of(false), devliteTheme],
});

/**
 * One EditorView per pane, created once. Switching tabs swaps the view's EditorState
 * (no DOM rebuild, no React re-render on keystrokes).
 */
export function EditorPane({ pane }: { pane: number }) {
  const host = useRef<HTMLDivElement>(null);
  const active = useEditorStore((s) => s.panes[pane]?.active ?? null);
  const focused = useEditorStore((s) => s.focused === pane);
  const conflict = useEditorStore((s) => (active ? s.meta[active]?.conflict : undefined));

  useEffect(() => {
    const parent = host.current;
    if (!parent) return;
    const view = new EditorView({
      parent,
      state: EMPTY_STATE,
      dispatchTransactions: (trs, v) => {
        v.update(trs);
        onViewTransactions(pane, v, trs);
      },
    });
    views.set(pane, view);
    shown.set(pane, null);
    const onFocus = (): void => {
      focusPane(pane);
      scheduleCursor();
    };
    view.contentDOM.addEventListener('focus', onFocus);
    return () => {
      view.contentDOM.removeEventListener('focus', onFocus);
      views.delete(pane);
      shown.delete(pane);
      view.destroy();
    };
  }, [pane]);

  useEffect(() => {
    const view = views.get(pane);
    if (!view) return;
    const current = shown.get(pane) ?? null;
    if (current !== active) {
      if (current) docs.get(current)?.scroll.set(pane, view.scrollSnapshot());
      const rec = active ? docs.get(active) : undefined;
      const st = rec?.states.get(pane);
      if (!active || !rec || !st) {
        view.setState(EMPTY_STATE);
        shown.set(pane, null);
        scheduleCursor();
        return;
      }
      view.setState(st);
      shown.set(pane, active);
      const snap = rec.scroll.get(pane);
      if (snap) view.dispatch({ effects: snap });
      scheduleCursor();
    }
    const rev = pendingReveal.get(pane);
    if (active && rev?.path === active) {
      pendingReveal.delete(pane);
      view.dispatch({ selection: { anchor: rev.anchor, head: rev.head }, effects: EditorView.scrollIntoView(rev.anchor, { y: 'center' }) });
      pendingFocus.add(pane);
    }
    if (pendingFocus.delete(pane) && active) view.focus();
  });

  return (
    <div className={`editor-pane ${focused ? 'is-focused' : ''}`} onMouseDown={() => focusPane(pane)}>
      <TabBar pane={pane} />
      {active && conflict && conflict !== 'none' ? <ConflictBanner path={active} conflict={conflict} /> : null}
      <div className="editor-pane__body">
        <div className="editor-pane__host" ref={host} />
        {active ? null : (
          <div className="editor-pane__empty">
            <p>Open a file from the Explorer, or press ⌘P to find one.</p>
            <p className="editor-pane__hints" aria-hidden="true">
              <span>
                <kbd>⌘</kbd>
                <kbd>P</kbd> Go to file
              </span>
              <span>
                <kbd>⇧</kbd>
                <kbd>⌘</kbd>
                <kbd>F</kbd> Search
              </span>
              <span>
                <kbd>⌃</kbd>
                <kbd>`</kbd> Terminal
              </span>
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

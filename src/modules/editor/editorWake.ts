/**
 * The editor of a project tab that goes to sleep, and back: tabs, split, cursors and scroll
 * positions, and which Markdown files show their preview. Plain JSON, stored by `tabSleep`.
 */
import { EditorView } from '@codemirror/view';
import { previewScroll, showPreview, showSource, usePreviewStore } from '../markdown/previewActions';
import { activateTab, openFile } from './editorActions';
import { EMPTY_PANE, useEditorStore } from './editorStore';
import { docs, shown, views } from './registry';

export interface SavedTab {
  path: string;
  anchor: number;
  head: number;
  /** Position of the first visible line. */
  top: number;
  /** Shows its rendered Markdown, scrolled this far; null: the source. */
  preview: number | null;
}

export interface SavedEditor {
  panes: { tabs: SavedTab[]; active: string | null }[];
  focused: number;
}

/** First visible position: of the view on screen, or as kept when its tab was left. */
function topOf(pane: number, path: string): number {
  const view = views.get(pane);
  if (view && shown.get(pane) === path) return view.lineBlockAtHeight(view.scrollDOM.scrollTop).from;
  const kept = docs.get(path)?.scroll.get(pane)?.value as { range?: { head?: unknown } } | undefined;
  return typeof kept?.range?.head === 'number' ? kept.range.head : 0;
}

export function saveEditor(): SavedEditor {
  const s = useEditorStore.getState();
  const inline = usePreviewStore.getState().inline;
  const previews = document.querySelectorAll('.editor-pane');
  return {
    focused: s.focused,
    panes: s.panes.map((p, pane) => ({
      active: p.active,
      tabs: p.tabs.map((path) => {
        const view = views.get(pane);
        const state = view && shown.get(pane) === path ? view.state : docs.get(path)?.states.get(pane);
        const sel = state?.selection.main;
        const el = path === p.active ? previews[pane]?.querySelector('.editor-pane__preview .md-preview') : null;
        return {
          path,
          anchor: sel?.anchor ?? 0,
          head: sel?.head ?? 0,
          top: topOf(pane, path),
          preview: inline[path] ? (el?.scrollTop ?? previewScroll.get(path) ?? 0) : null,
        };
      }),
    })),
  };
}

function place(pane: number, t: SavedTab): void {
  const rec = docs.get(t.path);
  const state = rec?.states.get(pane);
  if (!rec || !state) return;
  // The file may have changed on disk meanwhile.
  const at = (n: number): number => Math.max(0, Math.min(n, state.doc.length));
  const selection = { anchor: at(t.anchor), head: at(t.head) };
  const scroll = EditorView.scrollIntoView(at(t.top), { y: 'start', yMargin: 0 });
  const view = views.get(pane);
  if (view && shown.get(pane) === t.path) view.dispatch({ selection, effects: scroll });
  else {
    rec.states.set(pane, state.update({ selection }).state);
    rec.scroll.set(pane, scroll);
  }
}

/** Opens what was open. `current`: the project is still the one being restored. */
export async function restoreEditor(saved: SavedEditor, current: () => boolean): Promise<void> {
  for (const [pane, p] of saved.panes.entries()) {
    if (!current()) return;
    if (pane > 0) useEditorStore.setState((s) => ({ panes: [...s.panes, EMPTY_PANE].slice(0, pane + 1) }));
    for (const t of p.tabs) {
      if (!current()) return;
      if (t.preview !== null) previewScroll.set(t.path, t.preview);
      // Files that are gone are skipped quietly.
      await openFile(t.path, { pane, focus: false }).catch(() => undefined);
      if (useEditorStore.getState().meta[t.path]?.languageId === 'markdown') {
        if (t.preview === null) showSource(t.path);
        else showPreview(t.path);
      }
    }
    if (p.active && useEditorStore.getState().panes[pane]?.tabs.includes(p.active)) activateTab(pane, p.active);
  }
  // Once the panes show their files: opening one after the other moved what was behind.
  await new Promise((done) => setTimeout(done, 50));
  if (!current()) return;
  for (const [pane, p] of saved.panes.entries()) for (const t of p.tabs) place(pane, t);
  // A pane whose files are all gone is not kept.
  useEditorStore.setState((s) => {
    const panes = s.panes.filter((p, i) => i === 0 || p.tabs.length > 0);
    return { panes, focused: Math.min(Math.max(0, saved.focused), panes.length - 1) };
  });
}

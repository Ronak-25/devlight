import { create } from 'zustand';
import type { LineEnding } from '../../types/ipc';
import type { IndentInfo } from './indent';

export type Conflict = 'none' | 'changed' | 'deleted';

/** none: plain text · loading: grammar being fetched · on · off: disabled for a large file · failed */
export type Highlighting = 'none' | 'loading' | 'on' | 'off' | 'failed';

/** Reactive, render-relevant facts about an open document. No document text here. */
export interface DocMeta {
  path: string;
  name: string;
  dirty: boolean;
  readonly: boolean;
  large: boolean;
  lineEnding: LineEnding;
  bom: boolean;
  indent: IndentInfo;
  conflict: Conflict;
  languageId: string;
  languageName: string;
  highlighting: Highlighting;
  /** An image or Excel workbook shown in its viewer (no text document behind the tab). */
  image?: boolean;
  /** Bumped when such a file changes on disk, so the viewer reloads it. */
  revision?: number;
}

export interface PaneState {
  tabs: string[];
  active: string | null;
}

export interface CursorInfo {
  line: number;
  col: number;
  selections: number;
  selectedChars: number;
}

interface EditorStoreState {
  panes: PaneState[];
  focused: number;
  meta: Record<string, DocMeta>;
  cursor: CursorInfo | null;
}

export const EMPTY_PANE: PaneState = { tabs: [], active: null };

export const useEditorStore = create<EditorStoreState>()(() => ({
  panes: [EMPTY_PANE],
  focused: 0,
  meta: {},
  cursor: null,
}));

/** Updates a document's meta only if something actually changed (avoids needless renders). */
export function patchMeta(path: string, patch: Partial<DocMeta>): void {
  const cur = useEditorStore.getState().meta[path];
  if (!cur) return;
  const changed = (Object.keys(patch) as (keyof DocMeta)[]).some((k) => patch[k] !== cur[k]);
  if (!changed) return;
  useEditorStore.setState((s) => ({ meta: { ...s.meta, [path]: { ...cur, ...patch } } }));
}

export function activePath(): string | null {
  const s = useEditorStore.getState();
  return s.panes[s.focused]?.active ?? null;
}

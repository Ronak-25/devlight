/**
 * The editor's public entry points, without CodeMirror (Phase 9 optimization).
 *
 * CodeMirror and the editor actions are a separate chunk, loaded the first time it is needed:
 * when a folder's editor area mounts or a file is opened. Until then no document exists, so
 * actions that work on open documents (save, close, update on disk changes …) have nothing to
 * do and return immediately.
 */
import type { OpenOptions } from './editorActions';
import { EMPTY_PANE, useEditorStore } from './editorStore';
import { useUiStore } from '../../stores/ui';

type EditorActions = typeof import('./editorActions');

let mod: EditorActions | null = null;
let loading: Promise<EditorActions> | null = null;

export function loadEditor(): Promise<EditorActions> {
  loading ??= import('./editorActions').then(
    (m) => (mod = m),
    (e: unknown) => {
      loading = null; // allow a retry
      throw e;
    },
  );
  return loading;
}

/** For tests and diagnostics. */
export function editorLoaded(): boolean {
  return mod !== null;
}

export async function openFile(path: string, opts?: OpenOptions): Promise<void> {
  // A file opened while API Testing covers the editor brings the editor back to the front.
  if (useUiStore.getState().apiOpen) useUiStore.setState({ apiOpen: false });
  return (await loadEditor()).openFile(path, opts);
}

export async function toggleSplit(): Promise<void> {
  return (await loadEditor()).toggleSplit();
}

export async function setDocLanguage(path: string, languageId: string): Promise<void> {
  return (await loadEditor()).setDocLanguage(path, languageId);
}

// Below: nothing to do while the editor is not loaded (no document can be open).

export async function saveActive(): Promise<void> {
  return mod?.saveActive();
}

export async function saveAll(): Promise<boolean> {
  return mod ? mod.saveAll() : true;
}

export async function closeActiveTab(): Promise<void> {
  return mod?.closeActiveTab();
}

export async function closeOtherTabs(): Promise<void> {
  return mod?.closeOtherTabs();
}

export async function closeDeletedTabs(path: string): Promise<void> {
  return mod?.closeDeletedTabs(path);
}

export function cycleTab(delta: number): void {
  mod?.cycleTab(delta);
}

export function focusPaneEditor(pane: number): void {
  if (mod) mod.focusPaneEditor(pane);
  else if (pane < useEditorStore.getState().panes.length) useEditorStore.setState({ focused: pane });
}

export function dirtyPaths(): string[] {
  return mod ? mod.dirtyPaths() : [];
}

export async function closeAllDocuments(): Promise<boolean> {
  if (mod) return mod.closeAllDocuments();
  useEditorStore.setState({ panes: [EMPTY_PANE], focused: 0, meta: {}, cursor: null });
  return true;
}

export function handleFsChanged(paths: readonly string[]): void {
  mod?.handleFsChanged(paths);
}

export function renameOpenDocuments(oldPath: string, newPath: string): void {
  mod?.renameOpenDocuments(oldPath, newPath);
}

export function enableHighlighting(path: string): void {
  mod?.enableHighlighting(path);
}

export function applyWordWrap(on: boolean): void {
  mod?.applyWordWrap(on);
}

export function remeasureEditors(): void {
  mod?.remeasureEditors();
}

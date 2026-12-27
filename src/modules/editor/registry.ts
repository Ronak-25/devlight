import type { ChangeSet, EditorState, Extension, StateEffect, Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { EditorRules, LineEnding } from '../../types/ipc';
import type { DocConfig } from './setup';

/**
 * Editor state that must NOT live in React: document text and CodeMirror states.
 * React only sees `DocMeta` (editorStore). Everything here is released when a document's
 * last tab closes (see `disposeDoc`).
 */
export interface DocRecord {
  path: string;
  /** Text at last load/save; `dirty` = latest.doc differs from this. */
  saved: Text;
  /** Most recently updated state of this document (any pane). */
  latest: EditorState;
  /** One state per pane that has this document open. */
  states: Map<number, EditorState>;
  scroll: Map<number, StateEffect<unknown>>;
  config: DocConfig;
  /** Current content of the language compartment. */
  languageExt: Extension;
  /** Current content of the language-server compartment (completion, hover, diagnostics…). */
  lspExt: Extension;
  /** Full extension set used when a new pane state is created for this document. */
  extensions: Extension[];
  mtimeMs: number;
  lineEnding: LineEnding;
  bom: boolean;
  saving: boolean;
  /** From the project's .editorconfig. */
  rules?: EditorRules | null;
}

export const docs = new Map<string, DocRecord>();
/** Live EditorView per pane. */
export const views = new Map<number, EditorView>();
/** Path currently displayed by each pane's view. */
export const shown = new Map<number, string | null>();
export const pendingReveal = new Map<number, { path: string; anchor: number; head: number }>();
export const pendingFocus = new Set<number>();


type DocChangeListener = (path: string) => void;
const docChangeListeners = new Set<DocChangeListener>();

/** Subscribes to text changes of any open document (used by the Markdown preview). */
export function onDocChange(listener: DocChangeListener): () => void {
  docChangeListeners.add(listener);
  return () => docChangeListeners.delete(listener);
}

export function emitDocChange(path: string): void {
  for (const l of docChangeListeners) l(path);
}

/** Document lifecycle, for the language-server client. Edits are reported once per document. */
export type DocEvent =
  | { type: 'opened'; path: string }
  | { type: 'closed'; path: string }
  | { type: 'edited'; path: string; changes: ChangeSet; before: Text }
  | { type: 'replaced'; path: string }
  | { type: 'saved'; path: string }
  | { type: 'language'; path: string };

const docEventListeners = new Set<(e: DocEvent) => void>();

export function onDocEvent(listener: (e: DocEvent) => void): () => void {
  docEventListeners.add(listener);
  return () => docEventListeners.delete(listener);
}

export function emitDocEvent(e: DocEvent): void {
  for (const l of docEventListeners) l(e);
}

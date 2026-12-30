import { isExcelPath, isImagePath } from './imageFiles';
import { Annotation, type ChangeSpec, countColumn, EditorState, Text, Transaction, type TransactionSpec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { editorRules } from '../../services/dev';
import { fsService } from '../../services/fs';
import { toIpcError } from '../../services/ipc';
import { askChoice } from '../../stores/dialog';
import { notify, notifyError } from '../../stores/notify';
import { baseName, isWithin } from '../../utils/path';
import { useSettingsStore } from '../settings/settingsStore';
import { DEFAULT_INDENT, detectIndent, indentFor, tidyChanges } from './indent';
import { indentFolding } from './indentFold';
import { detectLanguageId } from '../languages/detect';
import { loadLanguage } from '../languages/loader';
import { languageById, PLAINTEXT_ID } from '../languages/registry';
import type { Extension } from '@codemirror/state';
import type { Draft } from '../../types/ipc';
import { isCsvPath, showPreview, showSource, usePreviewStore } from '../markdown/previewActions';
import { forgetClosed, rememberClosed, takeClosed } from './closedTabs';
import { renameBreakpoints } from '../debug/breakpoints';
import { renameBookmarks } from '../todos/bookmarks';
import { dropDrafts, moveDraft } from './drafts';
import { forgetPlaces, notePlace, travel, type Place } from './places';
import { docs, emitDocChange, emitDocEvent, pendingFocus, pendingReveal, shown, views, type DocRecord } from './registry';

/** Marks transactions that mirror an edit from another pane (or a reload), so they aren't re-propagated. */
export const syncAnnotation = Annotation.define<boolean>();
import { buildExtensions, languageCompartment, LARGE_FILE_BYTES, lspCompartment, stickyCompartment, wrapCompartment } from './setup';
import { docLanguage } from './docLanguage';
import { stickyScroll } from './sticky';
import { EMPTY_PANE, patchMeta, useEditorStore, type CursorInfo, type PaneState } from './editorStore';

export interface OpenOptions {
  pane?: number;
  /** 1-based line to reveal. */
  line?: number;
  /** 0-based UTF-16 column. */
  column?: number;
  /** Selection length from `column`. */
  length?: number;
  /** Move keyboard focus into the editor (default true). */
  focus?: boolean;
  /** The text of a file that is open in a viewer. */
  asText?: boolean;
}

const loading = new Map<string, Promise<DocRecord | null>>();
const dirtyTimers = new Map<string, ReturnType<typeof setTimeout>>();
const autoSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
let cursorTimer: ReturnType<typeof setTimeout> | undefined;

// ---------------------------------------------------------------------------------------------
// Opening

export async function openFile(path: string, opts: OpenOptions = {}): Promise<void> {
  // (Not when its text is open: a web page saved as .xls.)
  if (!opts.asText && !docs.has(path) && (isImagePath(path) || isExcelPath(path))) {
    openViewer(path, opts);
    return;
  }
  if (opts.asText && !docs.has(path)) {
    await viewerToText(path);
    return;
  }
  const fresh = !docs.has(path);
  const rec = docs.get(path) ?? (await loadDoc(path));
  if (!rec) return;
  // Markdown opens as its rendered preview and CSV as a table; opened at a line (search, a problem, go to), the source.
  if (useEditorStore.getState().meta[path]?.languageId === 'markdown' || isCsvPath(path)) {
    if (opts.line !== undefined) showSource(path);
    else if (fresh) showPreview(path);
  }
  const st = useEditorStore.getState();
  const pane = Math.min(opts.pane ?? st.focused, st.panes.length - 1);
  ensurePaneState(rec, pane);
  // The hidden source under a preview must not take the keyboard (typing would edit it unseen).
  const previewing = usePreviewStore.getState().inline[path] === true;
  if (opts.focus !== false && !previewing) pendingFocus.add(pane);
  useEditorStore.setState((s) => ({
    panes: s.panes.map((p, i) => (i === pane ? withTab(p, path) : p)),
    focused: pane,
  }));
  if (opts.line !== undefined) reveal(pane, path, opts.line, opts.column ?? 0, opts.length ?? 0);
  else if (opts.focus !== false && !previewing && shown.get(pane) === path) {
    // Already displayed: no re-render will happen, so focus now.
    pendingFocus.delete(pane);
    views.get(pane)?.focus();
  }
}

/** Shows the text of a file whose viewer is open, in the same tabs. */
async function viewerToText(path: string): Promise<void> {
  // The panes let go of the tab first: they draw a text only when its state is there.
  const panes = useEditorStore.getState().panes.flatMap((p, i) => (p.active === path ? [i] : []));
  useEditorStore.setState((s) => ({ panes: s.panes.map((p) => (p.active === path ? { ...p, active: null } : p)) }));
  const rec = await loadDoc(path);
  if (!rec) {
    // Not text either (a notice says so): without its tab, or the viewer would try again.
    useEditorStore.setState((s) => {
      const meta = { ...s.meta };
      delete meta[path];
      return { meta, panes: s.panes.map((p) => ({ ...p, tabs: p.tabs.filter((t) => t !== path) })) };
    });
    return;
  }
  for (const i of panes) ensurePaneState(rec, i);
  useEditorStore.setState((s) => ({ panes: s.panes.map((p, i) => (panes.includes(i) && p.active === null ? withTab(p, path) : p)) }));
}

/** Images and workbooks open in their viewer: a tab with meta but no text document. */
function openViewer(path: string, opts: OpenOptions): void {
  const st = useEditorStore.getState();
  const pane = Math.min(opts.pane ?? st.focused, st.panes.length - 1);
  useEditorStore.setState((s) => ({
    meta: s.meta[path]
      ? s.meta
      : {
          ...s.meta,
          [path]: {
            path,
            name: baseName(path),
            dirty: false,
            readonly: true,
            large: false,
            lineEnding: 'lf',
            bom: false,
            indent: DEFAULT_INDENT,
            conflict: 'none',
            languageId: isExcelPath(path) ? 'excel' : 'image',
            languageName: isExcelPath(path) ? 'Excel' : 'Image',
            highlighting: 'none',
            image: true,
            revision: 0,
          },
        },
    panes: s.panes.map((p, i) => (i === pane ? withTab(p, path) : p)),
    focused: pane,
  }));
  scheduleCursor();
}

function withTab(p: PaneState, path: string): PaneState {
  if (p.tabs.includes(path)) return { ...p, active: path };
  const at = p.active ? p.tabs.indexOf(p.active) + 1 : p.tabs.length;
  return { tabs: [...p.tabs.slice(0, at), path, ...p.tabs.slice(at)], active: path };
}

function ensurePaneState(rec: DocRecord, pane: number): void {
  if (!rec.states.has(pane)) {
    rec.states.set(pane, EditorState.create({ doc: rec.latest.doc, selection: rec.latest.selection, extensions: rec.extensions }));
  }
}

function firstLineOf(text: string): string {
  const nl = text.indexOf('\n');
  return (nl === -1 ? text : text.slice(0, nl)).slice(0, 200);
}

function loadDoc(path: string): Promise<DocRecord | null> {
  const pending = loading.get(path);
  if (pending) return pending;
  // Start fetching the likely grammar while the file is read.
  const guess = detectLanguageId(path);
  if (guess !== PLAINTEXT_ID) void loadLanguage(guess).catch(() => undefined);

  const task = (async (): Promise<DocRecord | null> => {
    try {
      // The project's .editorconfig, if it has one, before what the file looks like.
      const [file, rules] = await Promise.all([fsService.read(path), editorRules(path).catch(() => null)]);
      const lineEnding = rules?.lineEnding ?? file.lineEnding;
      const languageId = detectLanguageId(path, firstLineOf(file.content));
      const config = {
        languageId,
        readonly: file.readonly,
        large: file.size > LARGE_FILE_BYTES,
        indent: indentFor(rules, detectIndent(file.content)),
        wordWrap: useSettingsStore.getState().wordWrap,
        sticky: useSettingsStore.getState().stickyScroll,
      };
      const languageExt: Extension = [indentFolding, docLanguage.of(languageId)];
      const extensions = buildExtensions(config, languageExt);
      const state = EditorState.create({ doc: file.content, extensions });
      const rec: DocRecord = {
        path,
        saved: state.doc,
        latest: state,
        states: new Map(),
        scroll: new Map(),
        config,
        languageExt,
        lspExt: [],
        extensions,
        mtimeMs: file.mtimeMs,
        lineEnding,
        bom: file.bom,
        saving: false,
        rules,
      };
      docs.set(path, rec);
      const hasGrammar = languageId !== PLAINTEXT_ID;
      useEditorStore.setState((s) => ({
        meta: {
          ...s.meta,
          [path]: {
            path,
            name: baseName(path),
            dirty: false,
            readonly: config.readonly,
            large: config.large,
            lineEnding,
            bom: file.bom,
            indent: config.indent,
            conflict: 'none',
            languageId,
            languageName: languageById(languageId)?.name ?? 'Plain Text',
            highlighting: !hasGrammar ? 'none' : config.large ? 'off' : 'loading',
          },
        },
      }));
      if (config.readonly) notify(`${baseName(path)} opened read-only`);
      // Large files start without a grammar (parsing cost); the status bar offers to enable it.
      if (hasGrammar && !config.large) void applyLanguage(path, languageId);
      emitDocEvent({ type: 'opened', path });
      return rec;
    } catch (e) {
      notifyError(`Could not open ${baseName(path)}`, e, [{ label: 'Retry', run: () => void openFile(path) }]);
      return null;
    } finally {
      loading.delete(path);
    }
  })();
  loading.set(path, task);
  return task;
}

/** Applies a document's extension change to every pane state (live view or stored state). */
function reconfigureDoc(rec: DocRecord, spec: TransactionSpec): void {
  for (const [pane, st] of rec.states) {
    const view = views.get(pane);
    if (view && shown.get(pane) === rec.path) view.dispatch(spec);
    else rec.states.set(pane, st.update(spec).state);
  }
  // A document still loading into its first pane has no pane states yet.
  if (rec.states.size === 0) rec.latest = rec.latest.update(spec).state;
}

/** Loads the grammar for `languageId` and swaps it into the document's language compartment. */
async function applyLanguage(path: string, languageId: string): Promise<void> {
  const desc = languageById(languageId);
  if (!desc?.load) {
    setLanguageExt(path, [indentFolding, docLanguage.of(languageId)]);
    patchMeta(path, { highlighting: 'none' });
    return;
  }
  patchMeta(path, { highlighting: 'loading' });
  let support;
  try {
    support = await loadLanguage(languageId);
  } catch (e) {
    patchMeta(path, { highlighting: 'failed' });
    notifyError(`Could not load ${desc.name} support`, e);
    return;
  }
  const rec = docs.get(path);
  // The document was closed, or its language changed again, while the grammar loaded.
  if (!rec || rec.config.languageId !== languageId || !support) return;
  setLanguageExt(path, [support, docLanguage.of(languageId), desc.syntaxFolding ? [] : indentFolding]);
  patchMeta(path, { highlighting: 'on' });
}

function setLanguageExt(path: string, ext: Extension): void {
  const rec = docs.get(path);
  if (!rec) return;
  rec.languageExt = ext;
  rec.extensions = buildExtensions(rec.config, ext, rec.lspExt);
  reconfigureDoc(rec, { effects: languageCompartment.reconfigure(ext) });
}

/** "Change Language Mode": also enables highlighting on large files. */
export async function setDocLanguage(path: string, languageId: string): Promise<void> {
  const rec = docs.get(path);
  const desc = languageById(languageId);
  if (!rec || !desc) return;
  rec.config = { ...rec.config, languageId };
  patchMeta(path, { languageId, languageName: desc.name });
  emitDocEvent({ type: 'language', path });
  await applyLanguage(path, languageId);
}

/** Turns on syntax highlighting for a large file (off by default above 2 MB). */
export function enableHighlighting(path: string): void {
  const rec = docs.get(path);
  if (rec) void applyLanguage(path, rec.config.languageId);
}

function reveal(pane: number, path: string, line: number, column: number, length: number): void {
  const st = docs.get(path)?.states.get(pane);
  if (!st) return;
  const ln = st.doc.line(Math.max(1, Math.min(line, st.doc.lines)));
  const anchor = ln.from + Math.min(column, ln.length);
  const head = Math.min(anchor + length, ln.to);
  const view = views.get(pane);
  if (view && shown.get(pane) === path) {
    view.dispatch({ selection: { anchor, head }, effects: EditorView.scrollIntoView(anchor, { y: 'center' }) });
    view.focus();
  } else {
    pendingReveal.set(pane, { path, anchor, head });
  }
}

export function activateTab(pane: number, path: string): void {
  useEditorStore.setState((s) => ({
    panes: s.panes.map((p, i) => (i === pane ? { ...p, active: path } : p)),
    focused: pane,
  }));
}

export function focusPane(pane: number): void {
  if (useEditorStore.getState().focused !== pane && pane < useEditorStore.getState().panes.length) {
    useEditorStore.setState({ focused: pane });
  }
}

/** Focus the pane's editor (keyboard shortcut ⌘1/⌘2). */
export function focusPaneEditor(pane: number): void {
  if (pane >= useEditorStore.getState().panes.length) return;
  focusPane(pane);
  views.get(pane)?.focus();
}

export function cycleTab(delta: number): void {
  const s = useEditorStore.getState();
  const p = s.panes[s.focused];
  if (!p || p.tabs.length < 2 || !p.active) return;
  const i = p.tabs.indexOf(p.active);
  const next = p.tabs[(i + delta + p.tabs.length) % p.tabs.length];
  if (next) {
    pendingFocus.add(s.focused);
    activateTab(s.focused, next);
  }
}

// ---------------------------------------------------------------------------------------------
// Edits (called by EditorPane for every transaction batch)

export function onViewTransactions(pane: number, view: EditorView, trs: readonly Transaction[]): void {
  const path = shown.get(pane);
  if (!path) return;
  const rec = docs.get(path);
  if (!rec) return;
  rec.states.set(pane, view.state);
  rec.latest = view.state;

  const local = trs.filter((tr) => tr.docChanged && !tr.annotation(syncAnnotation));
  if (local.length > 0) {
    // Mirror the edit into every other pane showing (or holding) the same document.
    for (const [other, otherState] of rec.states) {
      if (other === pane) continue;
      const specs: TransactionSpec[] = local.map((tr) => ({
        changes: tr.changes,
        annotations: [syncAnnotation.of(true), Transaction.addToHistory.of(false)],
      }));
      const otherView = views.get(other);
      if (otherView && shown.get(other) === path) {
        for (const spec of specs) otherView.dispatch(spec);
      } else {
        let s = otherState;
        for (const spec of specs) s = s.update(spec).state;
        rec.states.set(other, s);
      }
    }
    rec.latest = view.state;
    for (const tr of local) emitDocEvent({ type: 'edited', path, changes: tr.changes, before: tr.startState.doc });
    scheduleDirtyCheck(path);
    scheduleAutoSave(path);
  }
  // Includes reloads from disk and edits mirrored from the other pane.
  if (trs.some((tr) => tr.docChanged)) emitDocChange(path);
  if (pane === useEditorStore.getState().focused && trs.some((tr) => tr.docChanged || tr.selection)) scheduleCursor();
}

export function cursorInfo(state: EditorState): CursorInfo {
  const main = state.selection.main;
  const line = state.doc.lineAt(main.head);
  return {
    line: line.number,
    col: countColumn(line.text.slice(0, main.head - line.from), state.tabSize) + 1,
    selections: state.selection.ranges.length,
    selectedChars: state.selection.ranges.reduce((n, r) => n + (r.to - r.from), 0),
  };
}

/** No line in an image, or in a Markdown file shown as a page. */
function placeOf(path: string, state: EditorState | null | undefined): Place {
  if (!state || usePreviewStore.getState().inline[path] === true) return { path, line: 0, column: 0 };
  const { head } = state.selection.main;
  const line = state.doc.lineAt(head);
  return { path, line: line.number, column: head - line.from };
}

/** Status-bar cursor updates are throttled: typing never re-renders React on every keystroke. */
export function scheduleCursor(): void {
  if (cursorTimer !== undefined) return;
  cursorTimer = setTimeout(() => {
    cursorTimer = undefined;
    const s = useEditorStore.getState();
    const path = s.panes[s.focused]?.active;
    const view = views.get(s.focused);
    const cursor = path && view && shown.get(s.focused) === path ? cursorInfo(view.state) : null;
    if (path) notePlace(placeOf(path, view && cursor ? view.state : null));
    const prev = s.cursor;
    if (
      prev?.line !== cursor?.line ||
      prev?.col !== cursor?.col ||
      prev?.selections !== cursor?.selections ||
      prev?.selectedChars !== cursor?.selectedChars
    ) {
      useEditorStore.setState({ cursor });
    }
  }, 50);
}

function isDirty(path: string): boolean {
  const rec = docs.get(path);
  return rec ? !rec.latest.doc.eq(rec.saved) : false;
}

function scheduleDirtyCheck(path: string): void {
  if (dirtyTimers.has(path)) return;
  dirtyTimers.set(
    path,
    setTimeout(() => {
      dirtyTimers.delete(path);
      patchMeta(path, { dirty: isDirty(path) });
    }, 100),
  );
}

function scheduleAutoSave(path: string): void {
  const { autoSave, autoSaveDelayMs } = useSettingsStore.getState();
  if (autoSave !== 'afterDelay') return;
  clearTimeout(autoSaveTimers.get(path));
  autoSaveTimers.set(
    path,
    setTimeout(() => {
      autoSaveTimers.delete(path);
      const m = useEditorStore.getState().meta[path];
      if (m && !m.readonly && m.conflict === 'none' && isDirty(path)) void saveDoc(path);
    }, autoSaveDelayMs),
  );
}

// ---------------------------------------------------------------------------------------------
// Saving / reloading

/** The file itself shows the buttons to choose with. */
function notifyConflict(name: string, path: string): void {
  notify(`${name} changed on disk. Reload it or overwrite it.`, 'error', [{ label: 'Show', run: () => void openFile(path) }]);
}

export async function saveDoc(path: string, opts: { force?: boolean } = {}): Promise<boolean> {
  const rec = docs.get(path);
  const meta = useEditorStore.getState().meta[path];
  if (!rec || !meta) return false;
  if (meta.readonly) {
    notify(`${meta.name} is read-only`, 'error');
    return false;
  }
  if (meta.conflict === 'changed' && !opts.force) {
    notifyConflict(meta.name, path);
    return false;
  }
  if (rec.saving) return false;
  rec.saving = true;
  const doc = rec.latest.doc;
  try {
    const stat = await fsService.write({
      path,
      content: doc.toString(),
      lineEnding: rec.lineEnding,
      bom: rec.bom,
      expectedMtimeMs: opts.force || meta.conflict === 'deleted' ? null : rec.mtimeMs,
    });
    rec.mtimeMs = stat.mtimeMs;
    rec.saved = doc;
    patchMeta(path, { conflict: 'none', dirty: !rec.latest.doc.eq(doc) });
    emitDocEvent({ type: 'saved', path });
    return true;
  } catch (e) {
    const err = toIpcError(e);
    if (err.kind === 'Conflict') {
      patchMeta(path, { conflict: 'changed' });
      notifyConflict(meta.name, path);
    } else {
      notifyError(`Could not save ${meta.name}`, err, [{ label: 'Retry', run: () => void saveDoc(path) }]);
    }
    return false;
  } finally {
    rec.saving = false;
  }
}

export async function saveActive(): Promise<void> {
  const s = useEditorStore.getState();
  const path = s.panes[s.focused]?.active;
  if (path) await saveFormatted(path);
}

/** ⌘S and Save All: formats first when that is turned on. Saves by themselves never do. */
async function saveFormatted(path: string): Promise<boolean> {
  if (useSettingsStore.getState().formatOnSave) {
    const { loadLsp } = await import('../lsp/lspEntry');
    await (await loadLsp()).formatBeforeSave(path).catch(() => undefined);
  }
  const rec = docs.get(path);
  if (rec?.rules && isDirty(path)) {
    const changes = tidyChanges(rec.latest.doc, rec.rules);
    if (changes.length > 0) editDoc(path, changes);
  }
  return saveDoc(path);
}

export async function saveAll(opts: { format?: boolean } = {}): Promise<boolean> {
  let ok = true;
  for (const path of [...docs.keys()]) {
    if (isDirty(path)) ok = (await (opts.format ? saveFormatted(path) : saveDoc(path))) && ok;
  }
  return ok;
}

/** Replaces the document with the file on disk in every pane, keeping cursors in range. */
export async function reloadDoc(path: string): Promise<void> {
  const rec = docs.get(path);
  if (!rec) return;
  try {
    const file = await fsService.read(path);
    const text = Text.of(file.content.split(/\r\n|\r|\n/));
    const spec = (s: EditorState): TransactionSpec => ({
      changes: { from: 0, to: s.doc.length, insert: text },
      selection: { anchor: Math.min(s.selection.main.head, text.length) },
      annotations: [syncAnnotation.of(true), Transaction.addToHistory.of(false)],
    });
    for (const [pane, st] of rec.states) {
      const view = views.get(pane);
      if (view && shown.get(pane) === path) view.dispatch(spec(view.state));
      else rec.states.set(pane, st.update(spec(st)).state);
    }
    const any = rec.states.values().next().value;
    if (any) rec.latest = any;
    rec.saved = rec.latest.doc;
    emitDocEvent({ type: 'replaced', path });
    rec.mtimeMs = file.mtimeMs;
    rec.lineEnding = rec.rules?.lineEnding ?? file.lineEnding;
    rec.bom = file.bom;
    patchMeta(path, { dirty: false, conflict: 'none', lineEnding: rec.lineEnding, bom: file.bom });
  } catch (e) {
    notifyError(`Could not reload ${baseName(path)}`, e);
  }
}

/** Reacts to watcher events for open documents: reload clean files, flag conflicts for dirty ones. */
export function handleFsChanged(paths: readonly string[]): void {
  for (const [path, rec] of docs) {
    if (rec.saving || !paths.some((p) => isWithin(path, p))) continue;
    void checkDisk(path);
  }
  // Open images and workbooks reload when their file changes.
  for (const m of Object.values(useEditorStore.getState().meta)) {
    if (m.image && paths.some((p) => isWithin(m.path, p))) patchMeta(m.path, { revision: (m.revision ?? 0) + 1 });
  }
}

async function checkDisk(path: string): Promise<void> {
  const rec = docs.get(path);
  if (!rec) return;
  let stat;
  try {
    stat = await fsService.stat(path);
  } catch {
    return;
  }
  const meta = useEditorStore.getState().meta[path];
  if (!meta || rec.saving) return;
  if (!stat.exists) {
    patchMeta(path, { conflict: 'deleted' });
  } else if (stat.mtimeMs === rec.mtimeMs) {
    if (meta.conflict === 'deleted') patchMeta(path, { conflict: 'none' });
  } else if (isDirty(path)) {
    patchMeta(path, { conflict: 'changed' });
  } else {
    await reloadDoc(path);
  }
}

/** Keeps open tabs pointing at the right file after a rename in the explorer. */
export function renameOpenDocuments(oldPath: string, newPath: string): void {
  const moved = new Map<string, string>();
  for (const m of Object.values(useEditorStore.getState().meta)) {
    if (m.image && isWithin(m.path, oldPath)) moved.set(m.path, newPath + m.path.slice(oldPath.length));
  }
  for (const path of [...docs.keys()]) {
    if (!isWithin(path, oldPath)) continue;
    const next = newPath + path.slice(oldPath.length);
    const rec = docs.get(path);
    if (!rec) continue;
    docs.delete(path);
    rec.path = next;
    docs.set(next, rec);
    moved.set(path, next);
  }
  if (moved.size === 0) return;
  for (const [from, to] of moved) {
    moveDraft(from, to);
    renameBreakpoints(from, to);
    renameBookmarks(from, to);
  }
  for (const [pane, p] of shown) if (p && moved.has(p)) shown.set(pane, moved.get(p) ?? p);
  const map = (p: string): string => moved.get(p) ?? p;
  useEditorStore.setState((s) => {
    const meta = { ...s.meta };
    for (const [from, to] of moved) {
      const m = meta[from];
      if (!m) continue;
      delete meta[from];
      meta[to] = { ...m, path: to, name: baseName(to) };
    }
    return {
      meta,
      panes: s.panes.map((p) => ({ tabs: p.tabs.map(map), active: p.active ? map(p.active) : null })),
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Closing

/** Closes a tab, asking about unsaved changes when this is the document's last tab. */
export async function closeTab(pane: number, path: string): Promise<boolean> {
  const s = useEditorStore.getState();
  if (!s.panes[pane]?.tabs.includes(path)) return true;
  const elsewhere = s.panes.some((p, i) => i !== pane && p.tabs.includes(path));
  if (!elsewhere && isDirty(path)) {
    const name = baseName(path);
    const choice = await askChoice({
      title: `Do you want to save the changes you made to ${name}?`,
      message: "Your changes will be lost if you don't save them.",
      choices: [
        { id: 'discard', label: "Don't Save", danger: true },
        { id: 'cancel', label: 'Cancel' },
        { id: 'save', label: 'Save', primary: true },
      ],
    });
    if (choice === 'save') {
      if (!(await saveDoc(path))) return false;
    } else if (choice !== 'discard') {
      return false;
    }
  }

  const rec = docs.get(path);
  if (!elsewhere) {
    const at = placeOf(path, rec?.states.get(pane));
    rememberClosed({ path, index: s.panes[pane].tabs.indexOf(path), at: at.line > 0 ? at : null });
  }
  rec?.states.delete(pane);
  rec?.scroll.delete(pane);
  if (pendingReveal.get(pane)?.path === path) pendingReveal.delete(pane);
  if (rec && rec.states.size === 0) disposeDoc(path);
  // A viewer's tab holds only meta: drop it when its last tab closes.
  if (!rec && !elsewhere && s.meta[path]?.image) {
    useEditorStore.setState((st) => {
      const meta = { ...st.meta };
      delete meta[path];
      return { meta };
    });
  }

  useEditorStore.setState((st) => {
    let panes = st.panes.map((p, i) => {
      if (i !== pane) return p;
      const idx = p.tabs.indexOf(path);
      const tabs = p.tabs.filter((t) => t !== path);
      const active = p.active === path ? (tabs[Math.min(idx, tabs.length - 1)] ?? null) : p.active;
      return { tabs, active };
    });
    let focused = st.focused;
    if (panes.length === 2 && panes[1]?.tabs.length === 0) {
      panes = [panes[0] ?? EMPTY_PANE];
      focused = 0;
    } else if (panes.length === 2 && panes[0]?.tabs.length === 0) {
      // The left pane emptied: the right pane becomes the only pane.
      movePaneStates(1, 0);
      panes = [panes[1] ?? EMPTY_PANE];
      focused = 0;
    }
    return { panes, focused };
  });
  if (pane === useEditorStore.getState().focused) pendingFocus.add(pane);
  scheduleCursor();
  return true;
}

/** Already open, or still on disk. */
const canOpen = async (path: string): Promise<boolean> =>
  useEditorStore.getState().meta[path] !== undefined || (await fsService.stat(path).then((s) => s.exists, () => false));

/** ⇧⌘T: the tab closed last comes back in its place, with the cursor where it was. */
export async function reopenClosedTab(): Promise<void> {
  for (let tab = takeClosed(); tab; tab = takeClosed()) {
    const { path, index, at } = tab;
    if (useEditorStore.getState().meta[path] || !(await canOpen(path))) continue;
    await openFile(path, at ?? {});
    useEditorStore.setState((s) => ({
      panes: s.panes.map((p, i) => {
        if (i !== s.focused || !p.tabs.includes(path)) return p;
        const tabs = p.tabs.filter((t) => t !== path);
        tabs.splice(Math.min(index, tabs.length), 0, path);
        return { ...p, tabs };
      }),
    }));
    return;
  }
  notify('No closed tab to reopen.');
}

/** ⌃- and ⌃⇧-: where the cursor was before, in this or another file. */
export function goToPlace(step: -1 | 1): Promise<void> {
  return travel(step, async ({ path, line, column }) => {
    if (!(await canOpen(path))) return false;
    await openFile(path, line > 0 ? { line, column } : {});
    return true;
  });
}

function movePaneStates(from: number, to: number): void {
  for (const rec of docs.values()) {
    const st = rec.states.get(from);
    if (st) {
      rec.states.set(to, st);
      rec.states.delete(from);
    }
    const sc = rec.scroll.get(from);
    if (sc) {
      rec.scroll.set(to, sc);
      rec.scroll.delete(from);
    }
  }
}

/** Releases everything held for a document (text, states, history, timers, meta). */
function disposeDoc(path: string): void {
  if (docs.has(path)) emitDocEvent({ type: 'closed', path });
  docs.delete(path);
  clearTimeout(dirtyTimers.get(path));
  dirtyTimers.delete(path);
  clearTimeout(autoSaveTimers.get(path));
  autoSaveTimers.delete(path);
  useEditorStore.setState((s) => {
    const meta = { ...s.meta };
    delete meta[path];
    return { meta };
  });
}

/** Closes tabs of a pane in order, asking about each unsaved one; stops if one is cancelled. */
export async function closeTabs(pane: number, paths: readonly string[]): Promise<boolean> {
  for (const path of paths) {
    if (!(await closeTab(pane, path))) return false;
  }
  return true;
}

/** The tabs a tab-menu command closes, given the tab it was opened on (VS Code's tab context menu). */
export function tabsToClose(
  tabs: readonly string[],
  at: string,
  which: 'others' | 'right' | 'saved' | 'all',
  dirty: (path: string) => boolean,
): string[] {
  if (which === 'others') return tabs.filter((t) => t !== at);
  if (which === 'right') return tabs.slice(tabs.indexOf(at) + 1);
  if (which === 'saved') return tabs.filter((t) => !dirty(t));
  return [...tabs];
}

export async function closeTabGroup(pane: number, at: string, which: 'others' | 'right' | 'saved' | 'all'): Promise<boolean> {
  const tabs = useEditorStore.getState().panes[pane]?.tabs ?? [];
  if (which === 'others' && tabs.includes(at)) activateTab(pane, at);
  return closeTabs(pane, tabsToClose(tabs, at, which, isDirty));
}

/** ⌥⌘T: close the other tabs of the focused pane. */
export async function closeOtherTabs(): Promise<void> {
  const s = useEditorStore.getState();
  const active = s.panes[s.focused]?.active;
  if (active) await closeTabGroup(s.focused, active, 'others');
}

/**
 * After a file or folder is deleted from the Explorer: close its tabs (and those of files inside
 * it), as VS Code does. Tabs with unsaved changes stay open, marked deleted, so no work is lost.
 */
export async function closeDeletedTabs(deleted: string): Promise<void> {
  for (;;) {
    const s = useEditorStore.getState();
    const pane = s.panes.findIndex((p) => p.tabs.some((t) => isWithin(t, deleted) && !isDirty(t)));
    const path = s.panes[pane]?.tabs.find((t) => isWithin(t, deleted) && !isDirty(t));
    if (pane < 0 || !path) break;
    if (!(await closeTab(pane, path))) break;
  }
  for (const path of docs.keys()) {
    if (isWithin(path, deleted)) patchMeta(path, { conflict: 'deleted' });
  }
}

export async function closeActiveTab(): Promise<void> {
  const s = useEditorStore.getState();
  const path = s.panes[s.focused]?.active;
  if (path) await closeTab(s.focused, path);
}

export async function toggleSplit(): Promise<void> {
  const s = useEditorStore.getState();
  if (s.panes.length === 1) {
    const active = s.panes[0]?.active ?? null;
    const rec = active ? docs.get(active) : undefined;
    if (rec) ensurePaneState(rec, 1);
    pendingFocus.add(1);
    useEditorStore.setState({ panes: [s.panes[0] ?? EMPTY_PANE, { tabs: active ? [active] : [], active }], focused: 1 });
    return;
  }
  for (const path of [...(s.panes[1]?.tabs ?? [])]) {
    if (!(await closeTab(1, path))) return;
  }
}

export function dirtyPaths(): string[] {
  return [...docs.keys()].filter(isDirty);
}

/** Asks about unsaved changes, then closes every document. Returns false if the user cancelled. */
export async function closeAllDocuments(): Promise<boolean> {
  const dirty = dirtyPaths();
  if (dirty.length > 0) {
    const first = dirty[0] ?? '';
    const choice = await askChoice({
      title: dirty.length === 1 ? `Save changes to ${baseName(first)}?` : `Save changes to ${dirty.length} files?`,
      message: "Your changes will be lost if you don't save them.",
      choices: [
        { id: 'discard', label: "Don't Save", danger: true },
        { id: 'cancel', label: 'Cancel' },
        { id: 'save', label: dirty.length === 1 ? 'Save' : 'Save All', primary: true },
      ],
    });
    if (choice === 'save') {
      if (!(await saveAll())) return false;
    } else if (choice !== 'discard') {
      return false;
    }
  }
  // Saved, or not wanted: nothing of it may come back.
  await dropDrafts();
  resetEditor();
  return true;
}

export function resetEditor(): void {
  forgetClosed();
  forgetPlaces();
  docs.clear();
  pendingReveal.clear();
  pendingFocus.clear();
  for (const t of dirtyTimers.values()) clearTimeout(t);
  for (const t of autoSaveTimers.values()) clearTimeout(t);
  dirtyTimers.clear();
  autoSaveTimers.clear();
  useEditorStore.setState({ panes: [EMPTY_PANE], focused: 0, meta: {}, cursor: null });
}

// ---------------------------------------------------------------------------------------------
// Settings that affect open editors

export function applyWordWrap(on: boolean): void {
  for (const rec of docs.values()) {
    rec.config = { ...rec.config, wordWrap: on };
    rec.extensions = buildExtensions(rec.config, rec.languageExt, rec.lspExt);
    reconfigureDoc(rec, { effects: wrapCompartment.reconfigure(on ? EditorView.lineWrapping : []) });
  }
}

export function applySticky(on: boolean): void {
  for (const rec of docs.values()) {
    rec.config = { ...rec.config, sticky: on };
    rec.extensions = buildExtensions(rec.config, rec.languageExt, rec.lspExt);
    if (!rec.config.large) reconfigureDoc(rec, { effects: stickyCompartment.reconfigure(on ? stickyScroll() : []) });
  }
}

export function remeasureEditors(): void {
  for (const v of views.values()) v.requestMeasure();
}

/** Swaps the language-server extensions of a document in every pane. */
export function setDocLspExtension(path: string, ext: Extension): void {
  const rec = docs.get(path);
  if (!rec) return;
  rec.lspExt = ext;
  rec.extensions = buildExtensions(rec.config, rec.languageExt, ext);
  reconfigureDoc(rec, { effects: lspCompartment.reconfigure(ext) });
}

/** Edits an open document wherever it is shown, or behind another tab; ⌘Z takes it back. */
export function editDoc(path: string, changes: ChangeSpec): boolean {
  const rec = docs.get(path);
  if (!rec || rec.config.readonly) return false;
  const view = paneView(path);
  if (view) {
    view.dispatch({ changes, userEvent: 'input.refactor' });
    return true;
  }
  const before = rec.latest.doc;
  const set = rec.latest.changes(changes);
  for (const [pane, st] of rec.states) rec.states.set(pane, st.update({ changes: set, userEvent: 'input.refactor' }).state);
  rec.latest = rec.states.values().next().value ?? rec.latest.update({ changes: set }).state;
  emitDocEvent({ type: 'edited', path, changes: set, before });
  emitDocChange(path);
  scheduleDirtyCheck(path);
  scheduleAutoSave(path);
  return true;
}

/** Puts text that was never saved back into its file, as an edit: still unsaved. */
export async function bringBack(d: Draft): Promise<'back' | 'same' | 'failed'> {
  if (!docs.has(d.path)) await openFile(d.path, { focus: false });
  const rec = docs.get(d.path);
  if (!rec) return 'failed';
  const text = Text.of(d.content.split('\n'));
  if (rec.latest.doc.eq(text)) return 'same';
  // Something was typed since: that is newer.
  if (isDirty(d.path) || rec.config.readonly) return 'failed';
  editDoc(d.path, { from: 0, to: rec.latest.doc.length, insert: text });
  // The file was changed since by something else: the user picks which one stays.
  if (rec.mtimeMs !== d.mtimeMs) patchMeta(d.path, { conflict: 'changed' });
  return 'back';
}

/** F9, and what else needs the focused editor's line. */
export function cursorPlace(): { path: string; line: number; state: EditorState } | null {
  const s = useEditorStore.getState();
  const path = shown.get(s.focused);
  const view = views.get(s.focused);
  return path && view ? { path, state: view.state, line: view.state.doc.lineAt(view.state.selection.main.head).number } : null;
}

/** Applies a transaction spec (e.g. diagnostics) to every pane state of a document. */
export function updateDocPanes(path: string, spec: (state: EditorState) => TransactionSpec): void {
  const rec = docs.get(path);
  if (!rec) return;
  for (const [pane, st] of rec.states) {
    const view = views.get(pane);
    if (view && shown.get(pane) === path) view.dispatch(spec(view.state));
    else rec.states.set(pane, st.update(spec(st)).state);
  }
  const any = rec.states.values().next().value;
  rec.latest = any ?? rec.latest.update(spec(rec.latest)).state;
}

// ---------------------------------------------------------------------------------------------
// Claude AI: what the focused editor shows, and edits from Claude.

export interface ActiveSelection {
  from: number;
  to: number;
  text: string;
  /** 1-based. */
  startLine: number;
  endLine: number;
}

export interface ActiveContext {
  path: string;
  languageId: string;
  text: string;
  selection: ActiveSelection | null;
}

function paneView(path: string): EditorView | null {
  const focused = useEditorStore.getState().focused;
  if (shown.get(focused) === path) return views.get(focused) ?? null;
  for (const [pane, p] of shown) if (p === path) return views.get(pane) ?? null;
  return null;
}

/** The focused editor's document and selection, or `null` without a text document. */
export function activeContext(): ActiveContext | null {
  const s = useEditorStore.getState();
  const path = s.panes[s.focused]?.active;
  const rec = path ? docs.get(path) : undefined;
  if (!path || !rec) return null;
  const state = paneView(path)?.state ?? rec.latest;
  const main = state.selection.main;
  return {
    path,
    languageId: s.meta[path]?.languageId ?? PLAINTEXT_ID,
    text: state.doc.toString(),
    selection: main.empty
      ? null
      : {
          from: main.from,
          to: main.to,
          text: state.sliceDoc(main.from, main.to),
          startLine: state.doc.lineAt(main.from).number,
          endLine: state.doc.lineAt(main.to).number,
        },
  };
}

/** The current (maybe unsaved) text of open document `path`, or `null` if it is not open. */
export function docText(path: string): string | null {
  return docs.get(path)?.latest.doc.toString() ?? null;
}

/** Inserts `text` at the focused editor's cursor, replacing the selection. */
export function insertAtCursor(text: string): boolean {
  const s = useEditorStore.getState();
  const path = shown.get(s.focused);
  const view = views.get(s.focused);
  if (!path || !view || view.state.readOnly) return false;
  view.dispatch(view.state.replaceSelection(text), { userEvent: 'input.paste', scrollIntoView: true });
  view.focus();
  return true;
}

/**
 * Replaces the whole text of `path` (opening it) as one edit the user can undo. The document is
 * left unsaved, like any other edit. Only the changed middle is replaced, so the cursor and
 * scroll position stay where they are when they can.
 */
export async function replaceDocText(path: string, text: string): Promise<boolean> {
  await openFile(path);
  const view = paneView(path);
  if (!view || view.state.readOnly) return false;
  const cur = view.state.doc.toString();
  if (cur === text) return true;
  let start = 0;
  const max = Math.min(cur.length, text.length);
  while (start < max && cur.charCodeAt(start) === text.charCodeAt(start)) start++;
  let end = 0;
  while (end < max - start && cur.charCodeAt(cur.length - 1 - end) === text.charCodeAt(text.length - 1 - end)) end++;
  view.dispatch({
    changes: { from: start, to: cur.length - end, insert: text.slice(start, text.length - end) },
    userEvent: 'input.ai',
    scrollIntoView: true,
  });
  return true;
}

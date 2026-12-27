/** Edits a language server asks for (a rename, a quick fix), in open files and in others. */
import { ChangeSet, Text } from '@codemirror/state';
import { fsService } from '../../services/fs';
import { toIpcError } from '../../services/ipc';
import { notify } from '../../stores/notify';
import { baseName } from '../../utils/path';
import { editDoc, saveDoc } from '../editor/editorActions';
import { useEditorStore } from '../editor/editorStore';
import { docs } from '../editor/registry';
import { textEditsToChanges, uriToPath, type TextEdit, type WorkspaceEdit } from './protocol';

interface FileEdits {
  path: string;
  version: number | null;
  edits: TextEdit[];
}

/** The edits by file. Throws when there is something in it other than changes of text. */
export function editsByFile(edit: WorkspaceEdit): FileEdits[] {
  const out = new Map<string, FileEdits>();
  const add = (uri: string, version: number | null, edits: readonly TextEdit[]): void => {
    const path = uriToPath(uri);
    if (!path) throw new Error(`${uri} is not a file DevLite can change.`);
    const had = out.get(path);
    if (had) had.edits.push(...edits);
    else out.set(path, { path, version, edits: [...edits] });
  };
  if (edit.documentChanges) {
    for (const c of edit.documentChanges) {
      if (!('textDocument' in c)) throw new Error('It also creates, renames or deletes files, which DevLite does not do yet.');
      add(c.textDocument.uri, c.textDocument.version ?? null, c.edits);
    }
  } else for (const [uri, edits] of Object.entries(edit.changes ?? {})) add(uri, null, edits);
  return [...out.values()].filter((f) => f.edits.length > 0);
}

interface Change {
  path: string;
  before: string;
  after: string;
}

const textOf = (content: string): Text => Text.of(content.split(/\r\n|\r|\n/));

/** Replaces a file that is not open, if it still holds `from`. False: it does not. */
async function rewrite(path: string, from: string, to: string): Promise<boolean> {
  const file = await fsService.read(path);
  if (textOf(file.content).toString() !== from) return false;
  await fsService.write({ path, content: to, lineEnding: file.lineEnding, bom: file.bom, expectedMtimeMs: file.mtimeMs });
  return true;
}

export interface EditOptions {
  /** Whether an open file still has the text the server answered for. */
  current: (path: string, version: number | null) => boolean;
}

/**
 * Applies an edit to every file it names, or to none. Files open in the editor change there (⌘Z
 * works); one that was saved is saved again, one with unsaved work stays unsaved. Files that are
 * not open change on disk.
 */
export async function applyWorkspaceEdit(edit: WorkspaceEdit, { current }: EditOptions): Promise<Change[]> {
  const open: Array<{ path: string; set: ChangeSet; saved: boolean; change: Change }> = [];
  const closed: Change[] = [];
  // Everything is worked out before anything changes.
  for (const { path, version, edits } of editsByFile(edit)) {
    const rec = docs.get(path);
    if (rec) {
      if (rec.config.readonly) throw new Error(`${baseName(path)} is read-only.`);
      const doc = rec.latest.doc;
      if (!current(path, version)) throw new Error(`${baseName(path)} changed meanwhile. Try again.`);
      const set = ChangeSet.of(textEditsToChanges(doc, edits), doc.length);
      const meta = useEditorStore.getState().meta[path];
      open.push({ path, set, saved: doc.eq(rec.saved) && meta?.conflict === 'none', change: { path, before: doc.toString(), after: set.apply(doc).toString() } });
    } else {
      const file = await fsService.read(path);
      if (file.readonly) throw new Error(`${baseName(path)} is read-only.`);
      const doc = textOf(file.content);
      closed.push({ path, before: doc.toString(), after: ChangeSet.of(textEditsToChanges(doc, edits), doc.length).apply(doc).toString() });
    }
  }
  // An open file may have been typed in while the others were read.
  const moved = open.find((o) => docs.get(o.path)?.latest.doc.toString() !== o.change.before);
  if (moved) throw new Error(`${baseName(moved.path)} changed meanwhile. Try again.`);

  const written: Change[] = [];
  try {
    for (const c of closed) {
      if (!(await rewrite(c.path, c.before, c.after))) throw new Error(`${baseName(c.path)} changed meanwhile. Try again.`);
      written.push(c);
    }
  } catch (e) {
    for (const c of written) await rewrite(c.path, c.after, c.before).catch(() => undefined);
    throw e;
  }
  const done = [...closed];
  for (const o of open) {
    // Typed in during the writes: its own positions would be wrong.
    if (docs.get(o.path)?.latest.doc.toString() !== o.change.before || !editDoc(o.path, o.set)) {
      notify(`${baseName(o.path)} was not changed: it was edited at the same moment.`, 'error');
      continue;
    }
    done.push(o.change);
    if (o.saved) await saveDoc(o.path);
  }
  return done;
}

/** Takes an edit back, file by file; one that was changed since is left alone. */
async function undo(changes: readonly Change[], what: string): Promise<void> {
  const left: string[] = [];
  for (const c of changes) {
    const rec = docs.get(c.path);
    try {
      if (!rec) {
        if (!(await rewrite(c.path, c.after, c.before))) left.push(c.path);
        continue;
      }
      if (rec.latest.doc.toString() !== c.after) {
        left.push(c.path);
        continue;
      }
      const saved = rec.latest.doc.eq(rec.saved);
      editDoc(c.path, { from: 0, to: c.after.length, insert: c.before });
      if (saved) await saveDoc(c.path);
    } catch (e) {
      left.push(`${c.path} (${toIpcError(e).message})`);
    }
  }
  if (left.length > 0) notify(`Not undone in ${left.map(baseName).join(', ')}: changed since.`, 'error');
  else notify(`Undone: ${what}`);
}

/** Says what changed, with Undo; not for a change in the one file in view, where ⌘Z does it. */
export function reportEdit(changes: readonly Change[], what: string): void {
  const only = changes.length === 1 ? changes[0] : undefined;
  if (changes.length === 0 || (only && docs.has(only.path))) return;
  const where = only ? baseName(only.path) : `${changes.length} files`;
  notify(`${what} in ${where}`, 'info', [{ label: 'Undo', run: () => void undo(changes, what) }]);
}

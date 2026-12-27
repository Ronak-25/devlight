/** The files Claude Code changed in the chats opened here, until each is kept or undone. */
import { create } from 'zustand';
import { claudeChangesService } from '../../services/dev';
import { fsService } from '../../services/fs';
import { askChoice } from '../../stores/dialog';
import { notify, notifyError } from '../../stores/notify';
import { useWorkspaceStore } from '../../stores/workspace';
import type { ClaudeChange } from '../../types/ipc';
import { baseName, parentPath } from '../../utils/path';
import { useEditorStore } from '../editor/editorStore';
import { embeddedCount } from '../terminal/terminalActions';

/** `rev` counts up each time files or their kept copies may have changed. */
export const useClaudeChanges = create<{ list: readonly ClaudeChange[]; rev: number }>()(() => ({ list: [], rev: 0 }));

const PAUSE_MS = 500;
let timer: ReturnType<typeof setTimeout> | undefined;

export async function refreshChanges(): Promise<void> {
  clearTimeout(timer);
  const root = useWorkspaceStore.getState().current?.root;
  if (!root) return;
  const list = await claudeChangesService.list().catch(() => null);
  if (list && useWorkspaceStore.getState().current?.root === root) useClaudeChanges.setState((s) => ({ list, rev: s.rev + 1 }));
}

/** Files changed on disk. Nothing to do in projects where Claude Code is not used. */
export function changesMayDiffer(): void {
  if (embeddedCount() === 0 && useClaudeChanges.getState().list.length === 0) return;
  clearTimeout(timer);
  timer = setTimeout(() => void refreshChanges(), PAUSE_MS);
}

export function resetChanges(): void {
  clearTimeout(timer);
  useClaudeChanges.setState({ list: [], rev: 0 });
}

const live = (): boolean => embeddedCount() > 0;

export async function keep(files: readonly ClaudeChange[]): Promise<void> {
  try {
    for (const f of files) await claudeChangesService.settle(f.path, null, live());
  } catch (e) {
    notifyError('Could not keep the changes', e);
  }
  await refreshChanges();
}

/** One change of a file is kept: `before`, with it, is what the rest is compared with. */
export async function keepPart(path: string, before: string): Promise<void> {
  const old = await claudeChangesService.before(path);
  const crlf = old.kind === 'text' && old.text.includes('\r\n');
  const bom = old.kind === 'text' && old.text.startsWith('\uFEFF') ? '\uFEFF' : '';
  await claudeChangesService.settle(path, bom + (crlf ? before.replace(/\n/g, '\r\n') : before), live());
  await refreshChanges();
}

async function undoOne(f: ClaudeChange): Promise<void> {
  const { path } = f;
  if (useEditorStore.getState().meta[path]?.dirty) throw new Error(`${baseName(path)} has edits that are not saved. Save or undo them first.`);
  if (f.before === 'new') await fsService.trash(path);
  else {
    const old = await claudeChangesService.before(path);
    if (old.kind !== 'text') return;
    if (f.deleted) await fsService.createFile(parentPath(path), baseName(path));
    const now = await fsService.read(path);
    const content = old.text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
    await fsService.write({ path, content, lineEnding: f.deleted && old.text.includes('\r\n') ? 'crlf' : now.lineEnding, bom: now.bom, expectedMtimeMs: now.mtimeMs });
  }
  await claudeChangesService.settle(path, null, live());
}

/** Files go back to how they were; files Claude made go to the Trash. */
export async function undo(files: readonly ClaudeChange[]): Promise<void> {
  const able = files.filter((f) => f.before !== 'none');
  const made = able.filter((f) => f.before === 'new').length;
  const first = able[0];
  if (!first) return;
  const choice = await askChoice({
    title: able.length === 1 ? `Undo Claude’s changes in ${baseName(first.path)}?` : `Undo Claude’s changes in ${able.length} files?`,
    message: `${made === able.length ? '' : 'Text goes back to how it was before, with anything you typed in it since. '}${made > 0 ? `${made === 1 ? 'The file' : `The ${made} files`} Claude made ${made === 1 ? 'goes' : 'go'} to the Trash.` : ''}`.trim(),
    choices: [
      { id: 'cancel', label: 'Cancel' },
      { id: 'undo', label: 'Undo Changes', danger: true, primary: true },
    ],
  });
  if (choice !== 'undo') return;
  let done = 0;
  for (const f of able) {
    try {
      await undoOne(f);
      done += 1;
    } catch (e) {
      notifyError(`Could not undo ${baseName(f.path)}`, e);
    }
  }
  if (done > 0) notify(done === 1 ? 'Changes undone' : `Changes undone in ${done} files`);
  await refreshChanges();
}

/** The old text with one changed block taken from the new. Offsets as in CodeMirror's merge, whose
 * blocks are whole lines with their break, also after the last. */
export function withBlock(before: string, now: string, b: { fromA: number; toA: number; fromB: number; toB: number }): string {
  const [a, n] = [`${before}\n`, `${now}\n`];
  return (a.slice(0, b.fromA) + n.slice(b.fromB, b.toB) + a.slice(b.toA)).replace(/\n$/, '');
}

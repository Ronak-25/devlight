/**
 * Keeps a copy of text that is not saved yet, outside the project, and brings it back when the
 * project opens again after a crash or a power cut. One timer, only while something is unsaved.
 */
import { draftService } from '../../services/dev';
import { fsService } from '../../services/fs';
import { notify, notifyError } from '../../stores/notify';
import type { Draft } from '../../types/ipc';
import { baseName } from '../../utils/path';
import { docs, onDocEvent } from './registry';

const PAUSE_MS = 1_500;
/** Copying takes longer for longer files: those wait longer. */
const PAUSE_PER_MB_MS = 3_000;
const MAX_CHARS = 4 * 1024 * 1024;

/** Edited since the last copy. */
const pending = new Set<string>();
/** Those there is a copy of. */
const kept = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;

function schedule(path: string): void {
  pending.add(path);
  const size = docs.get(path)?.latest.doc.length ?? 0;
  timer ??= setTimeout(flush, PAUSE_MS + (size / 1024 / 1024) * PAUSE_PER_MB_MS);
}

function flush(): void {
  timer = undefined;
  for (const path of pending) {
    const rec = docs.get(path);
    if (!rec || rec.latest.doc.eq(rec.saved)) void drop(path);
    else if (rec.latest.doc.length <= MAX_CHARS) {
      kept.add(path);
      // Only a safety copy: nothing to tell the user while the text itself is fine.
      void draftService.set(path, rec.latest.doc.toString(), rec.mtimeMs).catch(() => undefined);
    }
  }
  pending.clear();
}

async function drop(path: string): Promise<void> {
  pending.delete(path);
  if (kept.delete(path)) await draftService.set(path, null).catch(() => undefined);
}

/** The user chose not to save: nothing may come back. */
export async function dropDrafts(): Promise<void> {
  clearTimeout(timer);
  timer = undefined;
  pending.clear();
  await Promise.all([...kept].map(drop));
}

/** The file has another name now. */
export function moveDraft(from: string, to: string): void {
  const had = kept.has(from) || pending.has(from);
  void drop(from);
  if (had) schedule(to);
}

export function startDrafts(): () => void {
  const stop = onDocEvent((e) => {
    if (e.type === 'edited') schedule(e.path);
    else if (e.type === 'closed' || e.type === 'replaced') void drop(e.path);
    // Typed on while it was being written: still unsaved.
    else if (e.type === 'saved' && !pending.has(e.path)) void drop(e.path);
    else if (e.type === 'saved') {
      const rec = docs.get(e.path);
      if (rec?.latest.doc.eq(rec.saved)) void drop(e.path);
    }
  });
  return () => {
    stop();
    clearTimeout(timer);
    timer = undefined;
  };
}

/** After a project's files are open again. */
export async function restoreDrafts(isCurrent: () => boolean): Promise<void> {
  const list = await draftService.list().catch((): Draft[] => []);
  if (list.length === 0) return;
  const { bringBack } = await import('./editorApi');
  const back: string[] = [];
  for (const d of list) {
    if (!isCurrent()) return;
    const stat = await fsService.stat(d.path).catch(() => null);
    if (!stat) continue;
    kept.add(d.path);
    if (!stat.exists) {
      gone(d);
      continue;
    }
    const got = await bringBack(d).catch(() => 'failed' as const);
    if (got === 'back') back.push(baseName(d.path));
    else if (got === 'same') void drop(d.path);
  }
  if (back.length === 0) return;
  const names = back.length > 2 ? `${back[0]} and ${back.length - 1} other files` : back.join(' and ');
  notify(`Brought back your unsaved changes in ${names}. Save to keep them.`, 'info', [{ label: 'OK', run: () => undefined }]);
}

function gone(d: Draft): void {
  const name = baseName(d.path);
  notify(`You had unsaved changes in ${name}, but the file is no longer there.`, 'info', [
    {
      label: 'Create It Again',
      run: () =>
        void fsService
          .write({ path: d.path, content: d.content, lineEnding: 'lf', bom: false, expectedMtimeMs: null })
          .then(() => drop(d.path))
          .then(() => import('./editorApi'))
          .then((m) => m.openFile(d.path))
          .catch((e: unknown) => notifyError(`Could not create ${name}`, e)),
    },
    { label: 'Discard', run: () => void drop(d.path) },
  ]);
}

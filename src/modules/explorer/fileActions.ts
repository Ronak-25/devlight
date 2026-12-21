import { fsService } from '../../services/fs';
import { askChoice, askText } from '../../stores/dialog';
import { notify, notifyError } from '../../stores/notify';
import { baseName, parentPath, stemLength } from '../../utils/path';
import { openFile, renameOpenDocuments } from '../editor/editorApi';
import { expandDir, loadDir, selectPath } from './explorerStore';

/** Client-side mirror of the backend name rules, for immediate feedback (the backend re-validates). */
export function validateEntryName(name: string): string | null {
  const n = name.trim();
  if (!n) return 'Enter a name.';
  if (n === '.' || n === '..') return 'This name is not allowed.';
  if (/[\\/\0]/.test(n)) return 'Names cannot contain / or \\.';
  if (new TextEncoder().encode(n).length > 255) return 'Name is too long.';
  return null;
}

export async function createEntry(kind: 'file' | 'dir', dir: string): Promise<void> {
  const name = await askText({ title: kind === 'file' ? 'New File' : 'New Folder', initial: '', validate: validateEntryName });
  if (!name) return;
  try {
    const path = kind === 'file' ? await fsService.createFile(dir, name) : await fsService.createDir(dir, name);
    await expandDir(dir);
    await loadDir(dir);
    selectPath(path);
    if (kind === 'file') await openFile(path);
  } catch (e) {
    notifyError(`Could not create ${name}`, e);
  }
}

export async function renameEntry(path: string): Promise<void> {
  const current = baseName(path);
  const name = await askText({ title: 'Rename', initial: current, selectLength: stemLength(current), validate: validateEntryName });
  if (!name || name === current) return;
  try {
    const next = await fsService.rename(path, name);
    renameOpenDocuments(path, next);
    await loadDir(parentPath(path));
    selectPath(next);
  } catch (e) {
    notifyError(`Could not rename ${current}`, e);
  }
}

export async function trashEntry(path: string): Promise<void> {
  const name = baseName(path);
  const choice = await askChoice({
    title: `Move “${name}” to the Trash?`,
    message: 'You can restore it from the Trash.',
    choices: [
      { id: 'cancel', label: 'Cancel' },
      { id: 'trash', label: 'Move to Trash', primary: true, danger: true },
    ],
  });
  if (choice !== 'trash') return;
  try {
    await fsService.trash(path);
    await loadDir(parentPath(path));
    notify(`Moved ${name} to the Trash`);
  } catch (e) {
    notifyError(`Could not delete ${name}`, e);
  }
}

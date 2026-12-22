import { aiService, newRequestId } from '../../services/ai';
import { fsService } from '../../services/fs';
import { toIpcError } from '../../services/ipc';
import { useWorkspaceStore } from '../../stores/workspace';
import { isWithin, relativeTo, resolveRelative } from '../../utils/path';
import { activeContext, docText, replaceDocText } from '../editor/editorApi';
import { useAiStore } from './aiStore';

/** The file a code block applies to: the one it names (inside the project), else the focused one. */
export function targetFile(named: string | null): string | null {
  const root = useWorkspaceStore.getState().current?.root;
  if (named && root) {
    const rel = named.replace(/^\.?[\\/]/, '');
    const path = resolveRelative(root, rel);
    if (path && isWithin(path, root)) return path;
  }
  return activeContext()?.path ?? null;
}

export interface Proposal {
  path: string;
  label: string;
  /** `null` for a new file. */
  before: string | null;
  after: string;
}

/** The file's current text: the open (maybe unsaved) document, else the file on disk. */
async function currentText(path: string): Promise<string | null> {
  const open = docText(path);
  if (open !== null) return open;
  try {
    return (await fsService.read(path)).content.replace(/\r\n/g, '\n');
  } catch (e) {
    if (toIpcError(e).kind === 'NotFound' || /not found|No such file/i.test(toIpcError(e).message)) return null;
    throw e;
  }
}

/**
 * Works out the file as it would be with `code` applied. Claude merges the block into the file,
 * so a block that shows only part of a file changes only that part. `requestId` lets the caller
 * stop it.
 */
export async function proposeApply(path: string, code: string, requestId: string): Promise<Proposal | null> {
  const root = useWorkspaceStore.getState().current?.root ?? '';
  const label = root ? relativeTo(path, root) : path;
  const before = await currentText(path);
  if (before === null) return { path, label, before: null, after: code.endsWith('\n') ? code : `${code}\n` };
  const { settings } = useAiStore.getState();
  const after = await aiService.edit(
    {
      id: requestId,
      model: settings.model,
      path: label,
      language: label.split('.').pop() ?? '',
      instruction:
        'Apply this change to the selected code (the whole file). Change only what the change ' +
        'changes, keep everything else exactly as it is, and reply with the whole updated file:\n\n```\n' +
        code +
        '\n```',
      before: '',
      selection: before,
      after: '',
    },
    () => undefined,
  );
  if (after === null) return null;
  return { path, label, before, after: before.endsWith('\n') && !after.endsWith('\n') ? `${after}\n` : after };
}

/** Writes an accepted proposal into the editor (left unsaved, undoable), creating a new file. */
export async function acceptProposal(p: Proposal): Promise<boolean> {
  if (p.before === null) {
    const slash = Math.max(p.path.lastIndexOf('/'), p.path.lastIndexOf('\\'));
    await fsService.createFile(p.path.slice(0, slash), p.path.slice(slash + 1));
  }
  return replaceDocText(p.path, p.after);
}

export { newRequestId };

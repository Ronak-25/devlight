/** What Git says about the files and folders of the file list. */
import type { GitStatusEntry } from '../../types/ipc';

export type TreeMark = 'changed' | 'new' | 'conflict';

export interface TreeStatus {
  files: ReadonlyMap<string, TreeMark>;
  /** Folders with changes somewhere inside. */
  folders: ReadonlyMap<string, TreeMark>;
  /** New folders: Git names these once, not what is in them. */
  newFolders: readonly string[];
}

export const LETTER: Readonly<Record<TreeMark, string>> = { changed: 'M', new: 'U', conflict: '!' };
export const MARK_NAME: Readonly<Record<TreeMark, string>> = { changed: 'changed', new: 'new', conflict: 'has conflicts' };
const RANK: Readonly<Record<TreeMark, number>> = { new: 0, changed: 1, conflict: 2 };

const markOf = (e: GitStatusEntry): TreeMark => (e.kind === 'unmerged' ? 'conflict' : e.kind === 'untracked' || e.index === 'A' ? 'new' : 'changed');

export function treeStatus(repos: ReadonlyArray<{ root: string; entries: readonly GitStatusEntry[] }>, top: string): TreeStatus {
  const files = new Map<string, TreeMark>();
  const folders = new Map<string, TreeMark>();
  const newFolders: string[] = [];
  for (const { root, entries } of repos) {
    for (const e of entries) {
      if (e.kind === 'ignored') continue;
      const mark = markOf(e);
      const isFolder = e.path.endsWith('/');
      const path = `${root}/${isFolder ? e.path.slice(0, -1) : e.path}`;
      if (isFolder) {
        newFolders.push(path);
        folders.set(path, mark);
      } else files.set(path, mark);
      for (let i = path.lastIndexOf('/'); i > top.length; i = path.lastIndexOf('/', i - 1)) {
        const dir = path.slice(0, i);
        const had = folders.get(dir);
        // Marked at least as strongly already: so are the folders above it.
        if (had && RANK[had] >= RANK[mark]) break;
        folders.set(dir, mark);
      }
    }
  }
  return { files, folders, newFolders };
}

export function markFor(status: TreeStatus, path: string, isFolder: boolean): TreeMark | undefined {
  const known = (isFolder ? status.folders : status.files).get(path);
  return known ?? (status.newFolders.some((f) => path.startsWith(`${f}/`)) ? 'new' : undefined);
}

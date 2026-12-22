import { create } from 'zustand';
import type { GitStatus, GitStatusEntry } from '../../types/ipc';

export type GitView = 'unknown' | 'noGit' | 'noRepo' | 'repo';

export interface DiffTarget {
  path: string;
  origPath: string | null;
  staged: boolean;
  conflicted: boolean;
}

interface GitState {
  view: GitView;
  status: GitStatus | null;
  /** Label of the running operation ("Committing…"), null when idle. */
  busy: string | null;
  error: string | null;
  /** Why the last status read failed (shown while the view is still unknown). */
  statusError: string | null;
  /** Last remote-operation output (push/pull/fetch). */
  remoteMessage: string | null;
  message: string;
  amend: boolean;
  diff: DiffTarget | null;
  /** The diff tab is the one in front (false: another editor tab was picked; the diff tab stays). */
  diffShown: boolean;
  branchPicker: boolean;
  /** The branch picker lists starting points for Create Branch From…, not branches to switch to. */
  branchFrom: boolean;
  /** The Git Graph (history) view is open. */
  graph: boolean;
}

export const useGitStore = create<GitState>()(() => ({
  view: 'unknown',
  status: null,
  busy: null,
  error: null,
  statusError: null,
  remoteMessage: null,
  message: '',
  amend: false,
  diff: null,
  diffShown: false,
  branchPicker: false,
  branchFrom: false,
  graph: false,
}));

export interface Groups {
  conflicts: GitStatusEntry[];
  staged: GitStatusEntry[];
  changes: GitStatusEntry[];
  untracked: GitStatusEntry[];
}

/** VS Code-style groups. A file changed both in the index and the work tree is in both lists. */
export function groupEntries(entries: readonly GitStatusEntry[]): Groups {
  const g: Groups = { conflicts: [], staged: [], changes: [], untracked: [] };
  for (const e of entries) {
    if (e.kind === 'unmerged') g.conflicts.push(e);
    else if (e.kind === 'untracked') g.untracked.push(e);
    else if (e.kind !== 'ignored') {
      if (e.index !== '.') g.staged.push(e);
      if (e.worktree !== '.') g.changes.push(e);
    }
  }
  const byPath = (a: GitStatusEntry, b: GitStatusEntry): number => a.path.localeCompare(b.path);
  g.conflicts.sort(byPath);
  g.staged.sort(byPath);
  g.changes.sort(byPath);
  g.untracked.sort(byPath);
  return g;
}

/** Letter shown next to a file for one side of the change. */
export function statusLetter(e: GitStatusEntry, side: 'index' | 'worktree'): string {
  if (e.kind === 'untracked') return 'U';
  if (e.kind === 'unmerged') return '!';
  const c = side === 'index' ? e.index : e.worktree;
  return c === '.' ? '' : c === 'T' ? 'M' : c;
}

export function changeCount(status: GitStatus | null): number {
  return status ? status.entries.filter((e) => e.kind !== 'ignored').length : 0;
}

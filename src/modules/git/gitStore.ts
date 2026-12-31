import { create } from 'zustand';
import { isWithin } from '../../utils/path';
import type { GitRepo, GitStatus, GitStatusEntry } from '../../types/ipc';

export type GitView = 'unknown' | 'noGit' | 'noRepo' | 'repo';

export interface DiffTarget {
  /** The repository the file is in; another one may be shown meanwhile. */
  repo: string | null;
  path: string;
  origPath: string | null;
  staged: boolean;
  conflicted: boolean;
  /** What this commit changed in the file, not what is changed now. */
  commit?: { hash: string; subject: string };
  /** A kept save of the file (its time), against the file now. */
  version?: number;
  /** What Claude Code changed in it, against the text there was. */
  claude?: boolean;
}

interface GitState {
  view: GitView;
  /** The project's repositories; Source Control shows one of them at a time. */
  repos: GitRepo[];
  /** The root of the one shown. */
  repo: string | null;
  /** Commit messages begun in the others. */
  drafts: Record<string, { message: string; amend: boolean }>;
  status: GitStatus | null;
  /** Label of the running operation ("Committing…"), null when idle. */
  busy: string | null;
  error: string | null;
  /** Changed files of the folder's other repositories, by their root, for the file list. */
  others: Record<string, readonly GitStatusEntry[]>;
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
  /** What it looks for when it opens. */
  graphFind: string;
  /** The list of pull requests is open. */
  pulls: boolean;
  /** The file whose history is open. */
  /** `saves`: the kept saves of a file, not its commits. */
  history: { repo: string; path: string; saves?: boolean } | null;
}

export const useGitStore = create<GitState>()(() => ({
  view: 'unknown',
  repos: [],
  repo: null,
  drafts: {},
  status: null,
  others: {},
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
  graphFind: '',
  pulls: false,
  history: null,
}));

/** The repository a file is in: the innermost, when one holds another. */
export function repoOf(repos: readonly GitRepo[], path: string): GitRepo | undefined {
  let found: GitRepo | undefined;
  for (const r of repos) if (isWithin(path, r.root) && r.root.length > (found?.root.length ?? 0)) found = r;
  return found;
}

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

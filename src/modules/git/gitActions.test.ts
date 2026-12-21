import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitState, GitStatus, GitStatusEntry } from '../../types/ipc';

const calls: string[] = [];
let state: GitState;
let statusDelay = 0;

vi.mock('../../services/git', () => ({
  gitService: {
    status: vi.fn(async () => {
      calls.push('status');
      if (statusDelay) await new Promise((r) => setTimeout(r, statusDelay));
      return state;
    }),
    stage: vi.fn(async (paths: string[]) => {
      calls.push(`stage ${paths.join(',')}`);
      return null;
    }),
    unstage: vi.fn(async (paths: string[]) => {
      calls.push(`unstage ${paths.join(',')}`);
      return null;
    }),
    commit: vi.fn(async (message: string) => {
      calls.push(`commit ${message}`);
      return { oid: 'abc1234', summary: message.split('\n')[0] ?? '' };
    }),
    push: vi.fn(async () => {
      calls.push('push');
      throw { kind: 'Git', message: 'rejected: fetch first' };
    }),
    pull: vi.fn(async () => ({ message: 'Already up to date.' })),
    fetch: vi.fn(async () => ({ message: '' })),
  },
}));

import { commit, onFilesChanged, onSourceControlShown, pull, push, refreshStatus, scheduleRefresh, stage, unstage } from './gitActions';
import { groupEntries, statusLetter, useGitStore } from './gitStore';
import { useWorkspaceStore } from '../../stores/workspace';
import { useUiStore } from '../../stores/ui';
import { useLayoutStore } from '../../stores/layout';
import { useDialogStore } from '../../stores/dialog';

const entry = (path: string, index: string, worktree: string, kind: GitStatusEntry['kind'] = 'ordinary', origPath: string | null = null): GitStatusEntry => ({
  path,
  origPath,
  kind,
  index,
  worktree,
  submodule: false,
});

function repo(entries: GitStatusEntry[]): GitState {
  const status: GitStatus = {
    repoRoot: '/ws',
    branch: { head: 'main', oid: 'abc', upstream: 'origin/main', ahead: 0, behind: 0 },
    entries,
    truncated: false,
    operation: null,
    elapsedMs: 3,
  };
  return { kind: 'repo', status };
}

beforeEach(() => {
  calls.length = 0;
  statusDelay = 0;
  state = repo([]);
  useWorkspaceStore.setState({ current: { id: 1, root: '/ws', name: 'ws' } });
  useGitStore.setState({ view: 'unknown', status: null, busy: null, error: null, remoteMessage: null, message: '', amend: false });
  useUiStore.setState({ sidebar: 'explorer' });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('grouping', () => {
  it('puts each entry in the VS Code groups', () => {
    const g = groupEntries([
      entry('b.ts', 'M', 'M'),
      entry('a.ts', '.', 'M'),
      entry('new.ts', 'A', '.'),
      entry('n.ts', 'R', '.', 'renamed', 'o.ts'),
      entry('c.txt', 'U', 'U', 'unmerged'),
      entry('u.md', '?', '?', 'untracked'),
      entry('ig.log', '!', '!', 'ignored'),
    ]);
    expect(g.conflicts.map((e) => e.path)).toEqual(['c.txt']);
    expect(g.staged.map((e) => e.path)).toEqual(['b.ts', 'n.ts', 'new.ts']);
    expect(g.changes.map((e) => e.path)).toEqual(['a.ts', 'b.ts']);
    expect(g.untracked.map((e) => e.path)).toEqual(['u.md']);
    expect(statusLetter(entry('x', 'T', '.'), 'index')).toBe('M');
    expect(statusLetter(entry('x', '.', 'D'), 'worktree')).toBe('D');
    expect(statusLetter(entry('x', '?', '?', 'untracked'), 'worktree')).toBe('U');
  });
});

describe('refresh', () => {
  it('coalesces overlapping refreshes into one follow-up', async () => {
    statusDelay = 20;
    const a = refreshStatus();
    const b = refreshStatus();
    const c = refreshStatus();
    await Promise.all([a, b, c]);
    expect(calls.filter((x) => x === 'status')).toHaveLength(2);
    expect(useGitStore.getState().view).toBe('repo');
  });

  it('debounces bursts of events', async () => {
    vi.useFakeTimers();
    for (let i = 0; i < 10; i++) scheduleRefresh();
    await vi.advanceTimersByTimeAsync(350);
    expect(calls.filter((x) => x === 'status')).toHaveLength(1);
  });

  it('ignores file changes while Source Control is hidden, then refreshes once when shown', async () => {
    vi.useFakeTimers();
    useLayoutStore.setState((s) => ({ visible: { ...s.visible, explorer: true } }));
    await refreshStatus();
    calls.length = 0;
    onFilesChanged();
    await vi.advanceTimersByTimeAsync(400);
    expect(calls).toEqual([]);
    useUiStore.setState({ sidebar: 'git' });
    onSourceControlShown();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(['status']);
    onFilesChanged();
    await vi.advanceTimersByTimeAsync(400);
    expect(calls).toEqual(['status', 'status']);
  });

  it('reports a folder that is not a repository', async () => {
    state = { kind: 'noRepo' };
    await refreshStatus();
    expect(useGitStore.getState()).toMatchObject({ view: 'noRepo', status: null });
  });
});

describe('operations', () => {
  it('stages and unstages (renames include the old path) and refreshes afterwards', async () => {
    await stage([entry('a.ts', '.', 'M')]);
    await unstage([entry('n.ts', 'R', '.', 'renamed', 'o.ts')]);
    expect(calls).toEqual(['stage a.ts', 'status', 'unstage n.ts,o.ts', 'status']);
  });

  it('refuses to commit without a message; with nothing staged it offers Stage All & Commit', async () => {
    state = repo([entry('a.ts', '.', 'M')]);
    await refreshStatus();
    await commit();
    expect(useGitStore.getState().error).toMatch(/message/);
    useGitStore.setState({ message: 'Fix it' });
    // Declined: nothing is staged or committed.
    let pending = commit();
    const ask = useDialogStore.getState().current;
    expect(ask?.title).toMatch(/no staged changes/);
    ask?.resolve('cancel');
    await pending;
    expect(calls.some((c) => c.startsWith('stage') || c.startsWith('commit'))).toBe(false);
    // Accepted: the changes are staged, then committed.
    pending = commit();
    useDialogStore.getState().current?.resolve('stage');
    await pending;
    expect(calls).toContain('stage a.ts');
    expect(calls).toContain('commit Fix it');
  });

  it('commits staged changes and clears the message', async () => {
    state = repo([entry('a.ts', 'M', '.')]);
    await refreshStatus();
    useGitStore.setState({ message: 'Fix it\n\nbody' });
    await commit();
    expect(calls).toContain('commit Fix it\n\nbody');
    expect(useGitStore.getState()).toMatchObject({ message: '', error: null, busy: null });
  });

  it("shows git's message when an operation fails, and keeps the UI usable", async () => {
    await push();
    expect(useGitStore.getState()).toMatchObject({ error: 'rejected: fetch first', busy: null });
    await pull();
    expect(useGitStore.getState()).toMatchObject({ error: null, remoteMessage: 'Already up to date.' });
  });
});

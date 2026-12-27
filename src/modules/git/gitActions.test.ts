import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitRepo, GitState, GitStatus, GitStatusEntry } from '../../types/ipc';

const calls: string[] = [];
let state: GitState;
let statusDelay = 0;
let repos: GitRepo[] | null = [];
const fails = new Map<string, string>();
/** Refuses a call once, with Git's message. */
const failOnce = (call: string): void => {
  const message = fails.get(call);
  if (message === undefined) return;
  fails.delete(call);
  throw { kind: 'Git', message };
};

vi.mock('../../services/git', () => ({
  gitService: {
    repos: vi.fn(async () => repos),
    status: vi.fn(async (at: string | null) => {
      calls.push(at === '/ws' ? 'status' : `status ${at}`);
      if (statusDelay) await new Promise((r) => setTimeout(r, statusDelay));
      return at === '/ws' || state.kind !== 'repo' ? state : { ...state, status: { ...state.status, repoRoot: at } };
    }),
    stage: vi.fn(async (_at: string, paths: string[]) => {
      calls.push(`stage ${paths.join(',')}`);
      return null;
    }),
    unstage: vi.fn(async (_at: string, paths: string[]) => {
      calls.push(`unstage ${paths.join(',')}`);
      return null;
    }),
    commit: vi.fn(async (_at: string, message: string) => {
      calls.push(`commit ${message}`);
      return { oid: 'abc1234', summary: message.split('\n')[0] ?? '' };
    }),
    push: vi.fn(async () => {
      calls.push('push');
      throw { kind: 'Git', message: 'rejected: fetch first' };
    }),
    pull: vi.fn(async (at: string, mode?: string) => {
      calls.push(`pull ${at}${mode ? ` ${mode}` : ''}`);
      failOnce('pull');
      return { message: 'Already up to date.' };
    }),
    checkout: vi.fn(async (at: string, name: string, _remote: boolean, mode?: string) => {
      calls.push(`checkout ${at} ${name}${mode ? ` ${mode}` : ''}`);
      failOnce('checkout');
      return null;
    }),
    operation: vi.fn(async (at: string, abort: boolean) => {
      calls.push(`${abort ? 'abort' : 'continue'} ${at}`);
      return null;
    }),
    fetch: vi.fn(async () => ({ message: '' })),
  },
}));

import { abortOperation, checkout, commit, continueOperation, followActiveFile, onFilesChanged, onGitChanged, onSourceControlShown, pull, push, refreshStatus, refreshAll, scheduleRefresh, selectRepo, stage, sync, unstage } from './gitActions';
import { groupEntries, statusLetter, useGitStore } from './gitStore';
import { useWorkspaceStore } from '../../stores/workspace';
import { useUiStore } from '../../stores/ui';
import { useLayoutStore } from '../../stores/layout';
import { useNotifyStore } from '../../stores/notify';
import { useEditorStore } from '../editor/editorStore';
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
  repos = [{ root: '/ws', name: 'ws', branch: 'main' }];
  fails.clear();
  useWorkspaceStore.setState({ current: { id: 1, root: '/ws', name: 'ws' } });
  useGitStore.setState({ view: 'unknown', repos: [], repo: '/ws', drafts: {}, status: null, busy: null, error: null, remoteMessage: null, message: '', amend: false });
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

const answer = async (id: string): Promise<void> => {
  await vi.waitFor(() => expect(useDialogStore.getState().current).not.toBeNull());
  const d = useDialogStore.getState().current;
  useDialogStore.setState({ current: null });
  d?.resolve(id as never);
};

describe('several repositories', () => {
  const API = '/ws/backend';
  const WEB = '/ws/frontend';
  beforeEach(async () => {
    repos = [
      { root: API, name: 'backend', branch: 'dev' },
      { root: WEB, name: 'frontend', branch: 'main' },
    ];
    useGitStore.setState({ repo: null });
    await refreshAll();
    calls.length = 0;
  });

  it('shows one, with the branches of all, and works on the one picked', async () => {
    // The first one's status says `main`: a switch in a terminal shows in the list as well.
    expect(useGitStore.getState()).toMatchObject({ view: 'repo', repo: API, repos: [{ branch: 'main' }, { branch: 'main' }] });
    selectRepo(WEB);
    await refreshStatus();
    expect(useGitStore.getState().status?.repoRoot).toBe(WEB);
    await checkout('feature', false);
    expect(calls).toContain(`checkout ${WEB} feature`);
  });

  it('never shows one repository’s status as the other’s', async () => {
    statusDelay = 20;
    const slow = refreshStatus();
    selectRepo(WEB);
    await slow;
    expect(useGitStore.getState()).toMatchObject({ repo: WEB, status: { repoRoot: WEB } });
  });

  it('keeps a commit message with its repository', async () => {
    useGitStore.setState({ message: 'half', amend: true });
    selectRepo(WEB);
    expect(useGitStore.getState()).toMatchObject({ message: '', amend: false });
    await refreshStatus();
    selectRepo(API);
    expect(useGitStore.getState()).toMatchObject({ message: 'half', amend: true, drafts: {} });
    await refreshStatus();
  });

  it('follows the file in front, but not away from a commit being written', async () => {
    const stop = followActiveFile();
    const front = (path: string): void => useEditorStore.setState({ panes: [{ tabs: [path], active: path }], focused: 0 });
    front(`${WEB}/a.ts`);
    expect(useGitStore.getState().repo).toBe(WEB);
    front('/ws/notes.md');
    expect(useGitStore.getState().repo).toBe(WEB);
    await refreshStatus();
    useGitStore.setState({ message: 'half' });
    front(`${API}/a.ts`);
    expect(useGitStore.getState().repo).toBe(WEB);
    stop();
  });

  it('does not switch while an operation runs, nor finish it in another repository', async () => {
    state = repo([entry('a.ts', '.', 'M')]);
    await refreshStatus();
    useGitStore.setState({ message: 'Fix it' });
    statusDelay = 10;
    const staging = stage([entry('a.ts', '.', 'M')]);
    selectRepo(WEB);
    expect(useGitStore.getState().repo).toBe(API);
    await staging;
    const pending = commit();
    selectRepo(WEB); // while it asks
    await answer('stage');
    await pending;
    expect(calls.some((c) => c.startsWith('commit'))).toBe(false);
  });

  it('finds a new repository, and lets go of one that is gone', async () => {
    vi.useFakeTimers();
    repos = [{ root: WEB, name: 'frontend', branch: 'main' }];
    onGitChanged();
    await vi.advanceTimersByTimeAsync(400);
    expect(useGitStore.getState()).toMatchObject({ repo: WEB, view: 'repo' });
    repos = [];
    onFilesChanged(['/ws']); // back from the background
    await vi.advanceTimersByTimeAsync(400);
    expect(useGitStore.getState()).toMatchObject({ repo: null, view: 'noRepo', status: null });
    repos = null;
    await refreshAll();
    expect(useGitStore.getState().view).toBe('noGit');
  });
});

describe('when Git needs an answer', () => {
  it('asks how to join when both sides have new commits', async () => {
    await refreshAll();
    fails.set('pull', 'fatal: Need to specify how to reconcile divergent branches.');
    const pending = pull();
    await answer('rebase');
    await pending;
    expect(calls.filter((c) => c.startsWith('pull'))).toEqual(['pull /ws', 'pull /ws rebase']);
    expect(useGitStore.getState()).toMatchObject({ error: null, remoteMessage: 'Already up to date.' });
  });

  it('syncs by pulling first, even when nothing new is known', async () => {
    await refreshAll();
    if (state.kind === 'repo') state.status.branch.ahead = 1;
    await sync();
    expect(calls.filter((c) => c.startsWith('pu'))).toEqual(['pull /ws', 'push']);
    calls.length = 0;
    fails.set('pull', 'CONFLICT');
    await sync();
    expect(calls.filter((c) => c.startsWith('pu'))).toEqual(['pull /ws']);
  });

  it('continues, and aborts only after asking', async () => {
    if (state.kind === 'repo') state.status.operation = 'rebase';
    await refreshAll();
    await continueOperation();
    let pending = abortOperation();
    await answer('cancel');
    await pending;
    expect(calls.some((c) => c.startsWith('abort'))).toBe(false);
    pending = abortOperation();
    await answer('abort');
    await pending;
    expect(calls.filter((c) => /^(abort|continue)/.test(c))).toEqual(['continue /ws', 'abort /ws']);
  });

  it('says why a switch failed when the panel is closed', async () => {
    await refreshAll();
    fails.set('checkout', 'fatal: invalid reference: gone');
    await checkout('gone', false);
    expect(useNotifyStore.getState().popups.at(-1)).toMatchObject({ level: 'error', text: 'fatal: invalid reference: gone', actions: [{ label: 'Show' }] });
  });

  it('switches with the changes stashed when they are in the way', async () => {
    await refreshAll();
    fails.set('checkout', 'error: Your local changes to the following files would be overwritten by checkout:');
    const pending = checkout('dev', false);
    await answer('stash');
    await pending;
    expect(calls.filter((c) => c.startsWith('checkout'))).toEqual(['checkout /ws dev', 'checkout /ws dev stash']);
    expect(useGitStore.getState().error).toBeNull();
  });
});

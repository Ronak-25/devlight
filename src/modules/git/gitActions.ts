/**
 * Source control: status refresh (debounced, coalesced, only when something can have changed)
 * and explicit user operations. Every operation refreshes status afterwards.
 */
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { gitService } from '../../services/git';
import { runningInTauri, toIpcError } from '../../services/ipc';
import { notify } from '../../stores/notify';
import { askChoice, askText } from '../../stores/dialog';
import { fsService } from '../../services/fs';
import { setSidebar, useUiStore } from '../../stores/ui';
import { useLayoutStore } from '../../stores/layout';
import { useWorkspaceStore } from '../../stores/workspace';
import type { GitCheckoutMode, GitStatusEntry } from '../../types/ipc';
import { useGitStore, type DiffTarget } from './gitStore';

const REFRESH_DEBOUNCE_MS = 300;

let timer: ReturnType<typeof setTimeout> | null = null;
let inFlight: Promise<void> | null = null;
let again = false;
/** Changes seen while the view was hidden: refresh when it opens. */
let stale = true;

function sourceControlVisible(): boolean {
  return useUiStore.getState().sidebar === 'git' && useLayoutStore.getState().visible.explorer;
}

export async function refreshStatus(): Promise<void> {
  if (inFlight) {
    again = true;
    return inFlight;
  }
  if (!useWorkspaceStore.getState().current) {
    useGitStore.setState({ view: 'unknown', status: null, graph: false });
    return;
  }
  stale = false;
  inFlight = (async () => {
    try {
      const st = await gitService.status();
      if (st.kind === 'repo') useGitStore.setState({ view: 'repo', status: st.status, statusError: null });
      else useGitStore.setState({ view: st.kind, status: null, graph: false, statusError: null });
    } catch (e) {
      const message = toIpcError(e).message;
      // Before the first successful read there is no view to put a banner on: show it in place.
      if (useGitStore.getState().view === 'unknown') useGitStore.setState({ statusError: message });
      else useGitStore.setState({ error: message });
    } finally {
      inFlight = null;
    }
  })();
  await inFlight;
  if (again) {
    again = false;
    await refreshStatus();
  }
}

export function scheduleRefresh(): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void refreshStatus();
  }, REFRESH_DEBOUNCE_MS);
}

/** Working-tree file changes: refresh only while Source Control is visible. */
export function onFilesChanged(): void {
  if (sourceControlVisible()) scheduleRefresh();
  else stale = true;
}

/** The view became visible. */
export function onSourceControlShown(): void {
  if (stale || useGitStore.getState().view === 'unknown') void refreshStatus();
}

async function run<T>(label: string, op: () => Promise<T>): Promise<T | undefined> {
  if (useGitStore.getState().busy) return undefined;
  useGitStore.setState({ busy: label, error: null });
  try {
    return await op();
  } catch (e) {
    useGitStore.setState({ error: toIpcError(e).message });
    return undefined;
  } finally {
    useGitStore.setState({ busy: null });
    await refreshStatus();
  }
}

export const stage = (entries: readonly GitStatusEntry[]): Promise<unknown> =>
  run('Staging…', () => gitService.stage(pathsOf(entries)));

export const unstage = (entries: readonly GitStatusEntry[]): Promise<unknown> =>
  run('Unstaging…', () => gitService.unstage(pathsOf(entries, true)));

/**
 * VS Code's "Discard Changes": tracked files go back to their staged version (cannot be undone,
 * so it asks first); untracked files are moved to the Trash (recoverable). Staged changes stay.
 */
export async function discardChanges(entries: readonly GitStatusEntry[]): Promise<boolean> {
  const list = entries.filter((e) => e.kind !== 'unmerged' && e.kind !== 'ignored');
  if (list.length === 0 || useGitStore.getState().busy) return false;
  const tracked = list.filter((e) => e.kind !== 'untracked');
  const untracked = list.filter((e) => e.kind === 'untracked');
  const name = (e: GitStatusEntry): string => e.path.slice(e.path.lastIndexOf('/') + 1);
  const one = list.length === 1 ? list[0] : undefined;
  const title = one
    ? one.kind === 'untracked'
      ? `Delete “${name(one)}”?`
      : `Discard changes in “${name(one)}”?`
    : `Discard all changes in ${list.length} files?`;
  const parts: string[] = [];
  if (tracked.length > 0) parts.push('Unstaged changes will be lost. This cannot be undone.');
  if (untracked.length > 0)
    parts.push(one ? 'This file is untracked; it will be moved to the Trash.' : `${untracked.length} untracked ${untracked.length === 1 ? 'file' : 'files'} will be moved to the Trash.`);
  const choice = await askChoice({
    title,
    message: parts.join(' '),
    choices: [
      { id: 'cancel', label: 'Cancel' },
      { id: 'discard', label: one?.kind === 'untracked' ? 'Move to Trash' : one ? 'Discard File' : 'Discard All', primary: true, danger: true },
    ],
  });
  if (choice !== 'discard') return false;
  const root = useGitStore.getState().status?.repoRoot;
  const done = await run('Discarding…', async () => {
    if (tracked.length > 0) await gitService.discard(pathsOf(tracked));
    if (root) for (const e of untracked) await fsService.trash(`${root}/${e.path}`);
    return true;
  });
  const diff = useGitStore.getState().diff;
  if (done && diff && !diff.staged && list.some((e) => e.path === diff.path)) closeDiff();
  return done === true;
}

/** Both names of a rename are passed so the old path is restored too. */
function pathsOf(entries: readonly GitStatusEntry[], withOrig = false): string[] {
  const out = new Set<string>();
  for (const e of entries) {
    out.add(e.path);
    if (withOrig && e.origPath) out.add(e.origPath);
  }
  return [...out];
}

/**
 * Commits the staged changes. With nothing staged (and not amending) it offers VS Code's
 * "stage all and commit"; declining keeps the earlier behaviour (nothing happens). `then`
 * pushes or syncs after a successful commit (VS Code: Commit & Push, Commit & Sync).
 */
export async function commit(then?: 'push' | 'sync'): Promise<void> {
  const { message, amend, status } = useGitStore.getState();
  if (!message.trim()) {
    useGitStore.setState({ error: 'Enter a commit message.' });
    return;
  }
  const hasStaged = status?.entries.some((e) => e.kind !== 'untracked' && e.kind !== 'unmerged' && e.index !== '.') ?? false;
  if (!hasStaged && !amend) {
    const changes = status?.entries.filter((e) => e.kind !== 'ignored' && e.kind !== 'unmerged' && (e.kind === 'untracked' || e.worktree !== '.')) ?? [];
    if (changes.length === 0) {
      useGitStore.setState({ error: 'There are no changes to commit.' });
      return;
    }
    const choice = await askChoice({
      title: 'There are no staged changes to commit.',
      message: `Stage all ${changes.length} ${changes.length === 1 ? 'change' : 'changes'} and commit them directly?`,
      choices: [
        { id: 'cancel', label: 'Cancel' },
        { id: 'stage', label: 'Stage All & Commit', primary: true },
      ],
    });
    if (choice !== 'stage') return;
    if ((await run('Staging…', () => gitService.stage(pathsOf(changes)))) === undefined) return;
  }
  const result = await run('Committing…', () => gitService.commit(message, amend));
  if (result) {
    useGitStore.setState({ message: '', amend: false });
    notify(`Committed ${result.oid}: ${result.summary}`);
    if (then === 'push') await push();
    else if (then === 'sync') await sync();
  }
}

/** VS Code's Sync Changes: pull, then push. Publishes a branch that has no upstream yet. */
export async function sync(): Promise<void> {
  const branch = useGitStore.getState().status?.branch;
  if (!branch?.upstream) {
    await push();
    return;
  }
  if (branch.behind > 0) {
    const r = await run('Pulling…', gitService.pull);
    if (!r) return;
    useGitStore.setState({ remoteMessage: r.message });
  }
  if ((useGitStore.getState().status?.branch.ahead ?? branch.ahead) > 0) await push();
}

export async function stashChanges(): Promise<void> {
  const ok = await run('Stashing…', () => gitService.stash(useGitStore.getState().message.trim() || null));
  if (ok !== undefined) notify('Stashed all changes (including untracked files)');
}

export async function popStash(): Promise<void> {
  const ok = await run('Applying stash…', gitService.stashPop);
  if (ok !== undefined) notify('Applied and removed the latest stash');
}

/** VS Code's Undo Last Commit: the commit goes away, its changes stay staged. Asks first,
 * and warns when the commit may already be on the remote. */
export async function undoLastCommit(): Promise<void> {
  const branch = useGitStore.getState().status?.branch;
  const pushed = Boolean(branch?.upstream) && (branch?.ahead ?? 0) === 0;
  const choice = await askChoice({
    title: 'Undo the last commit?',
    message: pushed
      ? 'This commit may already be pushed. Undoing it rewrites your local history; its changes stay staged.'
      : 'The commit is removed and its changes stay staged, so you can edit and commit again.',
    choices: [
      { id: 'cancel', label: 'Cancel' },
      { id: 'undo', label: 'Undo Commit', primary: true, danger: pushed },
    ],
  });
  if (choice !== 'undo') return;
  const ok = await run('Undoing last commit…', gitService.undoLastCommit);
  if (ok !== undefined) notify('Undid the last commit; its changes are staged');
}

async function remote(label: string, op: () => Promise<{ message: string }>): Promise<void> {
  const r = await run(label, op);
  if (r) useGitStore.setState({ remoteMessage: r.message });
}

export const push = (): Promise<void> => remote('Pushing…', gitService.push);
export const pull = (): Promise<void> => remote('Pulling…', gitService.pull);
export const fetchRemote = (): Promise<void> => remote('Fetching…', gitService.fetch);

/** Git's refusal when local changes would be overwritten by the switch. */
const BLOCKED_BY_CHANGES = /would be overwritten by checkout|commit your changes or stash them/i;

/**
 * Switches branch. When local changes block it, asks like VS Code: Stash & Checkout,
 * Migrate Changes or Force Checkout.
 */
export async function checkout(name: string, isRemote: boolean, mode?: GitCheckoutMode): Promise<void> {
  useGitStore.setState({ branchPicker: false, branchFrom: false });
  if (useGitStore.getState().busy) return;
  useGitStore.setState({ busy: 'Switching branch…', error: null });
  let blocked = false;
  try {
    await gitService.checkout(name, isRemote, mode);
  } catch (e) {
    const message = toIpcError(e).message;
    if (!mode && BLOCKED_BY_CHANGES.test(message)) blocked = true;
    else useGitStore.setState({ error: message });
  } finally {
    useGitStore.setState({ busy: null });
    await refreshStatus();
  }
  if (!blocked) return;
  const choice = await askChoice({
    title: 'Your local changes would be overwritten by checkout.',
    message: `Choose what to do with them before switching to “${name}”.`,
    choices: [
      { id: 'cancel', label: 'Cancel' },
      { id: 'force', label: 'Force Checkout', danger: true },
      { id: 'migrate', label: 'Migrate Changes' },
      { id: 'stash', label: 'Stash & Checkout', primary: true },
    ],
  });
  if (choice === 'stash' || choice === 'migrate') await checkout(name, isRemote, choice);
  else if (choice === 'force') {
    const sure = await askChoice({
      title: 'Discard your local changes?',
      message: `Force Checkout switches to “${name}” and permanently loses the uncommitted changes. This cannot be undone.`,
      choices: [
        { id: 'cancel', label: 'Cancel' },
        { id: 'force', label: 'Discard & Checkout', primary: true, danger: true },
      ],
    });
    if (sure === 'force') await checkout(name, isRemote, 'force');
  }
}

/** Status bar branch: opens the branch list, as in VS Code. */
export function openBranchPicker(): void {
  useGitStore.setState({ branchPicker: true, branchFrom: false });
}

/** Creates `name` and switches to it, from the current commit or from `from` (a branch or tag). */
export async function createBranch(name: string, from?: string): Promise<void> {
  useGitStore.setState({ branchPicker: false, branchFrom: false });
  await run('Creating branch…', () => gitService.createBranch(name, from));
}

/** Quick checks while typing; Git itself has the final say. */
export function branchNameProblem(value: string): string | null {
  const v = value.trim();
  if (!v) return 'Enter a branch name.';
  if (/\s/.test(v)) return 'Branch names cannot contain spaces.';
  if (v.startsWith('-') || v.startsWith('/') || v.endsWith('/') || v.endsWith('.') || v.endsWith('.lock'))
    return 'This is not a valid branch name.';
  if (/\.\.|[~^:?*[\\]|@\{|\/\//.test(v)) return 'Branch names cannot contain .. ~ ^ : ? * [ \\ or @{.';
  return null;
}

/** Create Branch… / Create Branch From…: asks for the name, then creates and switches to it. */
export async function promptCreateBranch(from?: string): Promise<void> {
  useGitStore.setState({ branchPicker: false, branchFrom: false });
  const name = await askText({
    title: from ? `Create Branch From “${from}”` : 'Create Branch',
    message: from ? 'Name of the new branch. It starts from the selected branch or tag.' : 'Name of the new branch. It starts from the current commit.',
    initial: '',
    validate: branchNameProblem,
  });
  if (name) await createBranch(name.trim(), from);
}

/** Create Branch From…: pick the branch or tag to start from first. */
export function openCreateBranchFrom(): void {
  useGitStore.setState({ branchPicker: true, branchFrom: true });
}

export function openDiff(target: DiffTarget): void {
  useGitStore.setState({ diff: target, diffShown: true });
  if (useUiStore.getState().apiOpen) useUiStore.setState({ apiOpen: false });
}

export function closeDiff(): void {
  useGitStore.setState({ diff: null, diffShown: false });
}

/** Brings the diff tab to the front. */
export function showDiff(): void {
  if (!useGitStore.getState().diff) return;
  useGitStore.setState({ diffShown: true });
  if (useUiStore.getState().apiOpen) useUiStore.setState({ apiOpen: false });
}

/** Another editor tab was picked: the diff tab stays open behind it. */
export function hideDiff(): void {
  if (useGitStore.getState().diffShown) useGitStore.setState({ diffShown: false });
}

export function openGraph(): void {
  useGitStore.setState({ graph: true });
}

export function closeGraph(): void {
  useGitStore.setState({ graph: false });
}

export function showSourceControl(): void {
  setSidebar('git');
  const layout = useLayoutStore.getState();
  if (!layout.visible.explorer) layout.toggle('explorer');
}

let initialized = false;

/** Event wiring; the first status runs when a folder opens (for the branch in the status bar). */
export function initGit(): () => void {
  if (initialized || !runningInTauri()) return () => undefined;
  initialized = true;
  const unsubs: Array<() => void> = [];
  unsubs.push(
    useWorkspaceStore.subscribe((s, prev) => {
      if (s.current?.root === prev.current?.root) return;
      useGitStore.setState({ view: 'unknown', status: null, diff: null, diffShown: false, error: null, statusError: null, remoteMessage: null, message: '' });
      stale = true;
      if (s.current) void refreshStatus();
    }),
    useUiStore.subscribe((s, prev) => {
      if (s.sidebar === 'git' && prev.sidebar !== 'git') onSourceControlShown();
    }),
  );
  // This window's repository only: other windows have their own projects.
  const unlisten = getCurrentWebviewWindow().listen('git-changed', () => scheduleRefresh());
  if (useWorkspaceStore.getState().current) void refreshStatus();
  return () => {
    for (const u of unsubs) u();
    void unlisten.then((fn) => fn());
    initialized = false;
  };
}

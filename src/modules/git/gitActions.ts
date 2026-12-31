/**
 * Source control: status refresh (debounced, coalesced, only when something can have changed)
 * and explicit user operations. Every operation refreshes status afterwards.
 */
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { githubService } from '../../services/dev';
import { gitService } from '../../services/git';
import { runningInTauri, toIpcError } from '../../services/ipc';
import { notify } from '../../stores/notify';
import { kv } from '../../services/kv';
import { askChoice, askText } from '../../stores/dialog';
import { fsService } from '../../services/fs';
import { setSidebar, useUiStore } from '../../stores/ui';
import { useLayoutStore } from '../../stores/layout';
import { useWorkspaceStore } from '../../stores/workspace';
import type { GitBlock, GitCheckoutMode, GitPullMode, GitRepo, GitStatusEntry, Workspace } from '../../types/ipc';
import { useEditorStore } from '../editor/editorStore';
import { offerAccount } from './account';
import { repoOf, useGitStore, type DiffTarget } from './gitStore';

const REFRESH_DEBOUNCE_MS = 300;

let timer: ReturnType<typeof setTimeout> | null = null;
let inFlight: Promise<void> | null = null;
let again = false;
/** Changes seen while the view was hidden: refresh when it opens. */
let stale = true;
/** A file list with Git's colours can wait for a build or an install to be over. */
const TREE_DEBOUNCE_MS = 1_000;
/** Of a folder with many repositories, those whose files are coloured besides the one shown. */
const MAX_OTHERS = 10;
/** Repositories to read again for the file list. */
const touched = new Set<string>();
/** Repositories may have come, gone or switched branch: list them with the next status. */
let listRepos = true;

const repoNow = (): string | null => useGitStore.getState().repo;
/** By the project's id: the store takes no paths in its keys. */
const repoKey = (project: Workspace): string => `session.repo.${project.id}`;

const filesVisible = (): boolean => useUiStore.getState().sidebar === 'explorer' && useLayoutStore.getState().visible.explorer;

function sourceControlVisible(): boolean {
  return useUiStore.getState().sidebar === 'git' && useLayoutStore.getState().visible.explorer;
}

/** Which repository to show: the same one, the one last chosen, the open file's, or the first. */
async function pick(project: Workspace, repos: readonly GitRepo[]): Promise<string | null> {
  const has = (root: unknown): root is string => repos.some((r) => r.root === root);
  const now = repoNow();
  if (has(now)) return now;
  if (repos.length < 2) return repos[0]?.root ?? null;
  const last = await kv.get(repoKey(project)).catch(() => undefined);
  if (has(last)) return last;
  const file = activeFile();
  return ((file ? repoOf(repos, file) : undefined) ?? repos[0])?.root ?? null;
}

const activeFile = (): string | null => {
  const { panes, focused } = useEditorStore.getState();
  return panes[focused]?.active ?? null;
};

/** Shows another repository. What was typed for this one is kept for when it is shown again. */
function show(repo: string | null): void {
  const s = useGitStore.getState();
  if (s.repo === repo) return;
  const drafts = { ...s.drafts };
  if (s.repo !== null && (s.message.trim() || s.amend)) drafts[s.repo] = { message: s.message, amend: s.amend };
  const draft = repo === null ? undefined : drafts[repo];
  if (repo !== null) delete drafts[repo];
  useGitStore.setState({
    repo,
    drafts,
    view: 'unknown',
    status: null,
    message: draft?.message ?? '',
    amend: draft?.amend ?? false,
    error: null,
    statusError: null,
    remoteMessage: null,
  });
}

/** The reader picks the repository to work on. */
export function selectRepo(repo: string): void {
  const project = useWorkspaceStore.getState().current;
  if (!project || repoNow() === repo || useGitStore.getState().busy) return;
  show(repo);
  void kv.set(repoKey(project), repo).catch(() => undefined);
  void refreshStatus();
}

async function read(): Promise<void> {
  const project = useWorkspaceStore.getState().current;
  if (!project) return;
  // Another project opened meanwhile: its own refresh waits for this one to end.
  const left = (): boolean => useWorkspaceStore.getState().current?.root !== project.root;
  const listed = listRepos;
  if (listed) {
    listRepos = false;
    let repos: GitRepo[] | null;
    try {
      repos = await gitService.repos();
    } catch (e) {
      listRepos = true;
      throw e;
    }
    if (left()) return;
    if (repos === null) {
      useGitStore.setState({ view: 'noGit', repos: [], repo: null, status: null, graph: false, statusError: null });
      return;
    }
    const repo = await pick(project, repos);
    if (left()) return;
    useGitStore.setState({ repos });
    for (const r of repos) touched.add(r.root);
    show(repo);
  }
  const repo = repoNow();
  const st = repo === null ? ({ kind: 'noRepo' } as const) : await gitService.status(repo);
  if (left()) return;
  if (repoNow() !== repo) {
    again = true;
  } else if (st.kind === 'repo') {
    const { head } = st.status.branch;
    const { repos } = useGitStore.getState();
    const moved = repos.some((r) => r.root === repo && r.branch !== head);
    useGitStore.setState({
      view: 'repo',
      status: st.status,
      statusError: null,
      ...(moved ? { repos: repos.map((r) => (r.root === repo ? { ...r, branch: head } : r)) } : {}),
    });
  } else {
    useGitStore.setState({ view: st.kind, status: null, graph: false, statusError: null });
    // It was there when they were listed: look again, once.
    if (!listed && repo !== null) {
      listRepos = true;
      again = true;
    }
  }
}

/** The other repositories whose files changed, one after the other, while the file list shows. */
async function readOthers(): Promise<void> {
  const root = useWorkspaceStore.getState().current?.root;
  const { repos, repo } = useGitStore.getState();
  if (repo !== null) touched.delete(repo);
  if (!filesVisible()) return;
  for (const r of repos.slice(0, MAX_OTHERS)) {
    if (r.root === repo || !touched.delete(r.root)) continue;
    const st = await gitService.status(r.root).catch(() => null);
    if (useWorkspaceStore.getState().current?.root !== root) return;
    useGitStore.setState((s) => ({ others: { ...s.others, [r.root]: st?.kind === 'repo' ? st.status.entries : [] } }));
  }
}

async function readStatus(): Promise<void> {
  if (!useWorkspaceStore.getState().current) {
    useGitStore.setState({ view: 'unknown', repos: [], repo: null, status: null, graph: false });
    return;
  }
  stale = false;
  try {
    await read();
  } catch (e) {
    const message = toIpcError(e).message;
    // Before the first successful read there is no view to put a banner on: show it in place.
    if (useGitStore.getState().view === 'unknown') useGitStore.setState({ statusError: message });
    else useGitStore.setState({ error: message });
  }
}

/**
 * Reads the status. Asked for while one is being read, it is read once more, and every caller
 * waits for that one: what they did just before is in it.
 */
export function refreshStatus(): Promise<void> {
  again = true;
  inFlight ??= (async () => {
    try {
      while (again) {
        again = false;
        await readStatus();
        await readOthers();
      }
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

export function scheduleRefresh(wait = REFRESH_DEBOUNCE_MS): void {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void refreshStatus();
  }, wait);
}

/** The Refresh button: the repositories as well. */
export function refreshAll(): Promise<void> {
  listRepos = true;
  return refreshStatus();
}

/** Something in a `.git` changed: a switch, commit or fetch, here or in a terminal. */
export function onGitChanged(): void {
  listRepos = true;
  scheduleRefresh();
}

/** Working-tree file changes: refresh only while Source Control or the file list is visible. */
export function onFilesChanged(paths: readonly string[] = []): void {
  // The whole project: nothing was watched for a while, so a branch may have changed too.
  const root = useWorkspaceStore.getState().current?.root;
  if (root !== undefined && paths.includes(root)) onGitChanged();
  else {
    const { repos } = useGitStore.getState();
    for (const p of paths) {
      const at = repoOf(repos, p);
      if (at) touched.add(at.root);
    }
    if (sourceControlVisible()) scheduleRefresh();
    else {
      stale = true;
      if (filesVisible() && repos.length > 0) scheduleRefresh(TREE_DEBOUNCE_MS);
    }
  }
}

/** The view became visible. */
export function onSourceControlShown(): void {
  if (stale || useGitStore.getState().view === 'unknown') void refreshStatus();
}

/** The file list became visible: its colours may be old. */
function onFilesShown(): void {
  if (filesVisible() && (stale || touched.size > 0) && useGitStore.getState().repos.length > 0) scheduleRefresh();
}

interface RunOptions {
  /** Several steps are for one repository: a later one does not run once another is shown. */
  repo?: string | null;
  /** True: the message was dealt with. */
  onError?: (message: string) => boolean;
}

/** One operation at a time, on the repository shown. It stays shown until the status is back. */
async function run<T>(label: string, op: (repo: string | null) => Promise<T>, opts: RunOptions = {}): Promise<T | undefined> {
  const repo = repoNow();
  if (useGitStore.getState().busy || (opts.repo !== undefined && opts.repo !== repo)) return undefined;
  useGitStore.setState({ busy: label, error: null });
  try {
    return await op(repo);
  } catch (e) {
    const { message } = toIpcError(e);
    if (!opts.onError?.(message)) {
      useGitStore.setState({ error: message });
      // The panel shows it; without the panel nothing would seem to happen.
      if (!offerAccount(message) && !sourceControlVisible()) notify(message.length > 300 ? `${message.slice(0, 300)}…` : message, 'error', [{ label: 'Show', run: showSourceControl }]);
    }
    return undefined;
  } finally {
    await refreshStatus();
    useGitStore.setState({ busy: null });
  }
}

export const stage = (entries: readonly GitStatusEntry[]): Promise<unknown> =>
  run('Staging…', (repo) => gitService.stage(repo, pathsOf(entries)));

export const unstage = (entries: readonly GitStatusEntry[]): Promise<unknown> =>
  run('Unstaging…', (repo) => gitService.unstage(repo, pathsOf(entries, true)));

/** Stages one changed block, or takes it back out of what is staged. */
export const applyBlock = (target: DiffTarget, block: GitBlock): Promise<unknown> =>
  run(
    target.staged ? 'Unstaging…' : 'Staging…',
    async () => {
      await gitService.applyBlock(target.repo, target.path, target.origPath, target.staged, block);
      return true;
    },
    {
      onError: (m) => {
        notify(m, 'error');
        return true;
      },
    },
  );

/**
 * VS Code's "Discard Changes": tracked files go back to their staged version (cannot be undone,
 * so it asks first); untracked files are moved to the Trash (recoverable). Staged changes stay.
 */
export async function discardChanges(entries: readonly GitStatusEntry[]): Promise<boolean> {
  const list = entries.filter((e) => e.kind !== 'unmerged' && e.kind !== 'ignored');
  if (list.length === 0 || useGitStore.getState().busy) return false;
  const at = repoNow();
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
  const done = await run(
    'Discarding…',
    async (repo) => {
      if (tracked.length > 0) await gitService.discard(repo, pathsOf(tracked));
      if (root) for (const e of untracked) await fsService.trash(`${root}/${e.path}`);
      return true;
    },
    { repo: at },
  );
  const diff = useGitStore.getState().diff;
  if (done && diff && diff.repo === at && !diff.staged && list.some((e) => e.path === diff.path)) closeDiff();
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
  const { message, amend, status, repo } = useGitStore.getState();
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
    if ((await run('Staging…', (at) => gitService.stage(at, pathsOf(changes)), { repo })) === undefined) return;
  }
  const result = await run('Committing…', (at) => gitService.commit(at, message, amend), { repo });
  if (result) {
    useGitStore.setState({ message: '', amend: false });
    notify(`Committed ${result.oid}: ${result.summary}`);
    if (repoNow() !== repo) return;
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
  // Always: what is new on the remote is known only after asking it.
  const repo = repoNow();
  if (!(await pullInto(repo)) || repoNow() !== repo) return;
  if ((useGitStore.getState().status?.branch.ahead ?? 0) > 0) await push();
}

export async function stashChanges(): Promise<void> {
  const ok = await run('Stashing…', (repo) => gitService.stash(repo, useGitStore.getState().message.trim() || null));
  if (ok !== undefined) notify('Stashed all changes (including untracked files)');
}

export async function popStash(): Promise<void> {
  const ok = await run('Applying stash…', gitService.stashPop);
  if (ok !== undefined) notify('Applied and removed the latest stash');
}

/** VS Code's Undo Last Commit: the commit goes away, its changes stay staged. Asks first,
 * and warns when the commit may already be on the remote. */
export async function undoLastCommit(): Promise<void> {
  const repo = repoNow();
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
  const ok = await run('Undoing last commit…', gitService.undoLastCommit, { repo });
  if (ok !== undefined) notify('Undid the last commit; its changes are staged');
}

async function remote(label: string, op: (repo: string | null) => Promise<{ message: string }>): Promise<void> {
  const r = await run(label, op);
  if (r) useGitStore.setState({ remoteMessage: r.message });
}

export const push = (): Promise<void> => remote('Pushing…', gitService.push);
export const pull = async (): Promise<void> => void (await pullInto(repoNow()));
export const fetchRemote = (): Promise<void> => remote('Fetching…', gitService.fetch);

/** Git's refusal when both sides have new commits and no setting says how to join them. */
const DIVERGED = /divergent branches|need to specify how to reconcile|not possible to fast-forward/i;

/** Pulls; asks how when both sides have new commits. False when it did not go through. */
async function pullInto(repo: string | null, mode?: GitPullMode): Promise<boolean> {
  let diverged = false;
  const r = await run('Pulling…', (at) => gitService.pull(at, mode), {
    repo,
    onError: (m) => (diverged = !mode && DIVERGED.test(m)),
  });
  if (r) {
    useGitStore.setState({ remoteMessage: r.message });
    return true;
  }
  if (!diverged) return false;
  const choice = await askChoice({
    title: 'You and the remote both have new commits.',
    message: 'Merge joins the two with a merge commit. Rebase puts your commits after the remote’s.',
    choices: [
      { id: 'cancel', label: 'Cancel' },
      { id: 'rebase', label: 'Rebase' },
      { id: 'merge', label: 'Merge', primary: true },
    ],
  });
  return choice === 'merge' || choice === 'rebase' ? pullInto(repo, choice) : false;
}

/** After the conflicts are resolved and staged: goes on with the merge or rebase in progress. */
export async function continueOperation(): Promise<void> {
  await run('Continuing…', (repo) => gitService.operation(repo, false));
}

export async function abortOperation(): Promise<void> {
  const repo = repoNow();
  const op = useGitStore.getState().status?.operation;
  if (!op) return;
  const choice = await askChoice({
    title: `Abort the ${op}?`,
    message: `The branch goes back to how it was before the ${op}. Conflicts you resolved in it are lost.`,
    choices: [
      { id: 'cancel', label: 'Cancel' },
      { id: 'abort', label: `Abort ${op[0]?.toUpperCase()}${op.slice(1)}`, primary: true, danger: true },
    ],
  });
  if (choice === 'abort') await run('Aborting…', (at) => gitService.operation(at, true), { repo });
}

/** Git's refusal when local changes would be overwritten by the switch. */
const BLOCKED_BY_CHANGES = /would be overwritten by checkout|commit your changes or stash them/i;

/**
 * Switches branch. When local changes block it, asks like VS Code: Stash & Checkout,
 * Migrate Changes or Force Checkout.
 */
export async function checkout(name: string, isRemote: boolean, mode?: GitCheckoutMode, repo = repoNow()): Promise<void> {
  useGitStore.setState({ branchPicker: false, branchFrom: false });
  let blocked = false;
  await run('Switching branch…', (at) => gitService.checkout(at, name, isRemote, mode), {
    repo,
    onError: (m) => (blocked = !mode && BLOCKED_BY_CHANGES.test(m)),
  });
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
  if (choice === 'stash' || choice === 'migrate') await checkout(name, isRemote, choice, repo);
  else if (choice === 'force') {
    const sure = await askChoice({
      title: 'Discard your local changes?',
      message: `Force Checkout switches to “${name}” and permanently loses the uncommitted changes. This cannot be undone.`,
      choices: [
        { id: 'cancel', label: 'Cancel' },
        { id: 'force', label: 'Discard & Checkout', primary: true, danger: true },
      ],
    });
    if (sure === 'force') await checkout(name, isRemote, 'force', repo);
  }
}

/** Status bar branch: opens the branch list, as in VS Code. */
export function openBranchPicker(): void {
  useGitStore.setState({ branchPicker: true, branchFrom: false });
}

/** Creates `name` and switches to it, from the current commit or from `from` (a branch or tag). */
export async function createBranch(name: string, from?: string, repo = repoNow()): Promise<void> {
  useGitStore.setState({ branchPicker: false, branchFrom: false });
  await run('Creating branch…', (at) => gitService.createBranch(at, name, from), { repo });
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
  const repo = repoNow();
  useGitStore.setState({ branchPicker: false, branchFrom: false });
  const name = await askText({
    title: from ? `Create Branch From “${from}”` : 'Create Branch',
    message: from ? 'Name of the new branch. It starts from the selected branch or tag.' : 'Name of the new branch. It starts from the current commit.',
    initial: '',
    validate: branchNameProblem,
  });
  if (name) await createBranch(name.trim(), from, repo);
}

/** Create Branch From…: pick the branch or tag to start from first. */
export function openCreateBranchFrom(): void {
  useGitStore.setState({ branchPicker: true, branchFrom: true });
}

export function openDiff(target: DiffTarget): void {
  useGitStore.setState({ diff: target, diffShown: true });
  if (useUiStore.getState().apiOpen) useUiStore.setState({ apiOpen: false });
}

/** A file with merge conflicts: in the editor, at the first one, with buttons to settle each. */
export async function openConflict(repo: string, path: string): Promise<void> {
  const { openFile, docText } = await import('../editor/editorApi');
  const abs = `${repo}/${path}`;
  const stat = await fsService.stat(abs).catch(() => null);
  if (!stat?.exists) {
    // Deleted on one side: there is no text to settle.
    openDiff({ repo, path, origPath: null, staged: false, conflicted: true });
    return;
  }
  hideDiff();
  await openFile(abs);
  const line = (docText(abs) ?? '').split('\n').findIndex((l) => l.startsWith('<<<<<<< '));
  if (line >= 0) await openFile(abs, { line: line + 1 });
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

/** `find`: a commit to look for, by its id or its words. */
export function openGraph(find = ''): void {
  hideDiff();
  useGitStore.setState({ graph: true, graphFind: find, pulls: false, history: null });
}

export function closeGraph(): void {
  useGitStore.setState({ graph: false });
}

export function openPullRequests(): void {
  hideDiff();
  useGitStore.setState({ pulls: true, graph: false, history: null });
  if (useUiStore.getState().apiOpen) useUiStore.setState({ apiOpen: false });
}

export function closePullRequests(): void {
  useGitStore.setState({ pulls: false });
}

/** Switches to a pull request's branch; files with unsaved text stop it, as for any branch. */
export async function checkoutPullRequest(number: number): Promise<void> {
  const { dirtyPaths, saveAll } = await import('../editor/editorApi');
  if (dirtyPaths().length > 0 && !(await saveAll())) return;
  const ok = await run('Switching…', async (repo) => {
    await githubService.checkout(repo, number);
    return true;
  });
  if (ok) notify(`Switched to pull request ${number}`);
}

/** The commits that changed a file. */
export function openFileHistory(abs: string): void {
  const repo = repoOf(useGitStore.getState().repos, abs);
  if (!repo) {
    notify('This file is not in a Git repository.');
    return;
  }
  hideDiff();
  useGitStore.setState({ history: { repo: repo.root, path: abs.slice(repo.root.length + 1) } });
  if (useUiStore.getState().apiOpen) useUiStore.setState({ apiOpen: false });
}

/** Every kept save of a file, in Git or not. */
export function openLocalHistory(abs: string): void {
  const root = useWorkspaceStore.getState().current?.root;
  if (!root || !abs.startsWith(`${root}/`)) return;
  hideDiff();
  useGitStore.setState({ history: { repo: root, path: abs.slice(root.length + 1), saves: true } });
  if (useUiStore.getState().apiOpen) useUiStore.setState({ apiOpen: false });
}

export const openVersion = (root: string, path: string, version: number): void =>
  openDiff({ repo: root, path, origPath: null, staged: false, conflicted: false, version });

export function closeFileHistory(): void {
  useGitStore.setState({ history: null });
}

export function showSourceControl(): void {
  setSidebar('git');
  const layout = useLayoutStore.getState();
  if (!layout.visible.explorer) layout.toggle('explorer');
}

/** With several repositories, the one of the file in front is shown, as in VS Code. */
export function followActiveFile(): () => void {
  return useEditorStore.subscribe((s, prev) => {
    const path = s.panes[s.focused]?.active;
    if (!path || path === prev.panes[prev.focused]?.active) return;
    const { repos, message, amend } = useGitStore.getState();
    // Not away from a commit being written.
    if (repos.length < 2 || message.trim() || amend) return;
    const repo = repoOf(repos, path);
    if (repo) selectRepo(repo.root);
  });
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
      useGitStore.setState({
        view: 'unknown', repos: [], repo: null, drafts: {}, status: null, others: {}, diff: null, diffShown: false, history: null,
        error: null, statusError: null, remoteMessage: null, message: '', amend: false,
      });
      stale = true;
      listRepos = true;
      touched.clear();
      if (s.current) void refreshStatus();
    }),
    useUiStore.subscribe((s, prev) => {
      if (s.sidebar === 'git' && prev.sidebar !== 'git') onSourceControlShown();
      if (s.sidebar === 'explorer' && prev.sidebar !== 'explorer') onFilesShown();
    }),
    useLayoutStore.subscribe((s, prev) => {
      if (s.visible.explorer && !prev.visible.explorer) onFilesShown();
    }),
  );
  unsubs.push(followActiveFile());
  // This window's repositories only: other windows have their own projects.
  const unlisten = getCurrentWebviewWindow().listen('git-changed', onGitChanged);
  if (useWorkspaceStore.getState().current) void refreshStatus();
  return () => {
    for (const u of unsubs) u();
    void unlisten.then((fn) => fn());
    initialized = false;
  };
}

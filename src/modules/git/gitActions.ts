/**
 * Source control: status refresh (debounced, coalesced, only when something can have changed)
 * and explicit user operations. Every operation refreshes status afterwards.
 */
import { listen } from '@tauri-apps/api/event';
import { gitService } from '../../services/git';
import { runningInTauri, toIpcError } from '../../services/ipc';
import { notify } from '../../stores/notify';
import { setSidebar, useUiStore } from '../../stores/ui';
import { useLayoutStore } from '../../stores/layout';
import { useWorkspaceStore } from '../../stores/workspace';
import type { GitStatusEntry } from '../../types/ipc';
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
      if (st.kind === 'repo') useGitStore.setState({ view: 'repo', status: st.status });
      else useGitStore.setState({ view: st.kind, status: null, graph: false });
    } catch (e) {
      useGitStore.setState({ error: toIpcError(e).message });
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
  if (stale) void refreshStatus();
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

/** Both names of a rename are passed so the old path is restored too. */
function pathsOf(entries: readonly GitStatusEntry[], withOrig = false): string[] {
  const out = new Set<string>();
  for (const e of entries) {
    out.add(e.path);
    if (withOrig && e.origPath) out.add(e.origPath);
  }
  return [...out];
}

export async function commit(): Promise<void> {
  const { message, amend, status } = useGitStore.getState();
  if (!message.trim()) {
    useGitStore.setState({ error: 'Enter a commit message.' });
    return;
  }
  const hasStaged = status?.entries.some((e) => e.kind !== 'untracked' && e.kind !== 'unmerged' && e.index !== '.') ?? false;
  if (!hasStaged && !amend) {
    useGitStore.setState({ error: 'Nothing is staged. Stage changes with + first.' });
    return;
  }
  const result = await run('Committing…', () => gitService.commit(message, amend));
  if (result) {
    useGitStore.setState({ message: '', amend: false });
    notify(`Committed ${result.oid}: ${result.summary}`);
  }
}

async function remote(label: string, op: () => Promise<{ message: string }>): Promise<void> {
  const r = await run(label, op);
  if (r) useGitStore.setState({ remoteMessage: r.message });
}

export const push = (): Promise<void> => remote('Pushing…', gitService.push);
export const pull = (): Promise<void> => remote('Pulling…', gitService.pull);
export const fetchRemote = (): Promise<void> => remote('Fetching…', gitService.fetch);

export async function checkout(name: string, isRemote: boolean): Promise<void> {
  useGitStore.setState({ branchPicker: false });
  await run('Switching branch…', () => gitService.checkout(name, isRemote));
}

export async function createBranch(name: string): Promise<void> {
  useGitStore.setState({ branchPicker: false });
  await run('Creating branch…', () => gitService.createBranch(name));
}

export function openDiff(target: DiffTarget): void {
  useGitStore.setState({ diff: target });
}

export function closeDiff(): void {
  useGitStore.setState({ diff: null });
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
      useGitStore.setState({ view: 'unknown', status: null, diff: null, error: null, remoteMessage: null, message: '' });
      stale = true;
      if (s.current) void refreshStatus();
    }),
    useUiStore.subscribe((s, prev) => {
      if (s.sidebar === 'git' && prev.sidebar !== 'git') onSourceControlShown();
    }),
  );
  const unlisten = listen('git-changed', () => scheduleRefresh());
  if (useWorkspaceStore.getState().current) void refreshStatus();
  return () => {
    for (const u of unsubs) u();
    void unlisten.then((fn) => fn());
    initialized = false;
  };
}

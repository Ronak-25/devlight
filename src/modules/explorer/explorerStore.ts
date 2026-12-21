import { create } from 'zustand';
import { fsService } from '../../services/fs';
import { toIpcError } from '../../services/ipc';
import { notifyError } from '../../stores/notify';
import type { DirEntry } from '../../types/ipc';
import { isWithin, parentPath } from '../../utils/path';

interface ExplorerState {
  root: string | null;
  /** Listings of loaded directories. A directory is listed only when first expanded. */
  children: Record<string, DirEntry[]>;
  expanded: Record<string, boolean>;
  selected: string | null;
}

export const useExplorerStore = create<ExplorerState>()(() => ({ root: null, children: {}, expanded: {}, selected: null }));

const inflight = new Map<string, Promise<void>>();

export function setExplorerRoot(root: string | null): void {
  inflight.clear();
  useExplorerStore.setState({ root, children: {}, expanded: {}, selected: null });
  if (root) void loadDir(root);
}

export function loadDir(path: string): Promise<void> {
  const pending = inflight.get(path);
  if (pending) return pending;
  const task = (async () => {
    try {
      const entries = await fsService.listDir(path);
      const { root } = useExplorerStore.getState();
      if (!root || !isWithin(path, root)) return; // workspace changed meanwhile
      useExplorerStore.setState((s) => ({ children: { ...s.children, [path]: entries } }));
    } catch (error) {
      const err = toIpcError(error);
      if (err.kind === 'NotFound') forget(path);
      else notifyError('Could not list folder', err);
    } finally {
      inflight.delete(path);
    }
  })();
  inflight.set(path, task);
  return task;
}

/** Drops a directory (and everything below it) from the loaded/expanded state. */
function forget(path: string): void {
  useExplorerStore.setState((s) => {
    const children = Object.fromEntries(Object.entries(s.children).filter(([k]) => !isWithin(k, path)));
    const expanded = Object.fromEntries(Object.entries(s.expanded).filter(([k]) => !isWithin(k, path)));
    return { children, expanded };
  });
}

export async function expandDir(path: string): Promise<void> {
  useExplorerStore.setState((s) => ({ expanded: { ...s.expanded, [path]: true } }));
  if (!useExplorerStore.getState().children[path]) await loadDir(path);
}

export function collapseDir(path: string): void {
  useExplorerStore.setState((s) => {
    const expanded = { ...s.expanded };
    delete expanded[path];
    return { expanded };
  });
}

export function toggleDir(path: string): void {
  if (useExplorerStore.getState().expanded[path]) collapseDir(path);
  else void expandDir(path);
}

export function collapseAll(): void {
  useExplorerStore.setState({ expanded: {} });
}

export function selectPath(path: string | null): void {
  useExplorerStore.setState({ selected: path });
}

/** Re-lists loaded directories affected by watcher events. Never walks the tree. */
export async function refreshForChanges(paths: readonly string[]): Promise<void> {
  const { root, children } = useExplorerStore.getState();
  if (!root) return;
  const loaded = Object.keys(children);
  let targets: string[];
  if (paths.includes(root)) {
    targets = loaded; // rescan: OS dropped events
  } else {
    const dirs = new Set<string>();
    for (const p of paths) {
      dirs.add(parentPath(p));
      dirs.add(p);
    }
    targets = loaded.filter((d) => dirs.has(d));
  }
  await Promise.all(targets.map((d) => loadDir(d)));
}

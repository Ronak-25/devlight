/**
 * The files used last in this project, newest first, for ⌘P. Written a second after another
 * file comes to the front; read once, when the project opens.
 */
import { kv } from '../../services/kv';
import { useWorkspaceStore } from '../../stores/workspace';
import type { QuickOpenItem } from '../../types/ipc';
import { baseName, isWithin, relativeTo } from '../../utils/path';
import { useEditorStore } from './editorStore';

const MAX = 50;
const key = (id: number): string => `session.recent.${id}`;

let files: string[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

export const recentFiles = (): readonly string[] => files;

function use(path: string): void {
  const project = useWorkspaceStore.getState().current;
  if (!project || files[0] === path || !isWithin(path, project.root)) return;
  files = [path, ...files.filter((f) => f !== path)].slice(0, MAX);
  clearTimeout(timer);
  timer = setTimeout(() => void kv.set(key(project.id), files).catch(() => undefined), 1_000);
}

async function load(): Promise<void> {
  clearTimeout(timer); // of the project before
  files = [];
  const project = useWorkspaceStore.getState().current;
  if (!project) return;
  const saved = await kv.get(key(project.id)).catch(() => undefined);
  if (useWorkspaceStore.getState().current?.id !== project.id || !Array.isArray(saved)) return;
  const known = saved.filter((f): f is string => typeof f === 'string' && isWithin(f, project.root));
  files = [...new Set([...files, ...known])].slice(0, MAX);
}

/** Called once per page. */
export function startRecentFiles(): () => void {
  void load();
  const offs = [
    useWorkspaceStore.subscribe((s, prev) => {
      if (s.current?.root !== prev.current?.root) void load();
    }),
    useEditorStore.subscribe((s, prev) => {
      const now = s.panes[s.focused]?.active;
      if (now && now !== prev.panes[prev.focused]?.active) use(now);
    }),
  ];
  return () => offs.forEach((off) => off());
}

/**
 * Recent files above the others. Nothing typed: the recent ones, without the file in front (so
 * ⌘P Enter goes back to the one before). Typed: those with it in their name, after an exact name.
 */
export function withRecent(found: readonly QuickOpenItem[], recent: readonly string[], query: string, root: string, front: string | null): { items: QuickOpenItem[]; recent: number } {
  const q = query.trim().toLowerCase();
  const exact = q ? found.filter((i) => baseName(i.path).toLowerCase() === q) : [];
  const skip = new Set(exact.map((i) => i.path));
  const top: QuickOpenItem[] = [];
  for (const path of recent) {
    if (skip.has(path) || (!q && path === front)) continue;
    const relPath = relativeTo(path, root);
    const at = q ? baseName(path).toLowerCase().indexOf(q) : 0;
    if (at < 0) continue;
    skip.add(path);
    const start = relPath.length - baseName(path).length + at;
    top.push(found.find((i) => i.path === path) ?? { path, relPath, score: 0, positions: Array.from({ length: q.length }, (_, i) => start + i) });
  }
  return { items: [...exact, ...top, ...found.filter((i) => !skip.has(i.path))], recent: top.length };
}

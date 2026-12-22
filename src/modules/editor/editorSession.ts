/**
 * Per-project editor session: the files open in each project (and which one was in front) are
 * remembered under `session.files.<root>` and reopened the next time that project opens, so
 * every project tab comes back as it was after DevLite restarts.
 *
 * Cheap: one store subscription, a debounced write when the open tabs change, nothing read
 * until a project opens. Files that no longer exist are skipped quietly.
 */
import { kv } from '../../services/kv';
import { useWorkspaceStore } from '../../stores/workspace';
import { openFile } from './editorApi';
import { useEditorStore } from './editorStore';

export interface EditorSession {
  files: string[];
  active: string | null;
}

const key = (root: string): string => `session.files.${root}`;
const MAX_FILES = 30;

let timer: ReturnType<typeof setTimeout> | undefined;
let held = false;
let restoring = false;

/** What to remember of the editor now (files under `root`, in tab order, no duplicates). */
export function snapshot(root: string): EditorSession {
  const st = useEditorStore.getState();
  const inside = (p: string): boolean => p.startsWith(`${root}/`);
  const files = [...new Set(st.panes.flatMap((p) => p.tabs))].filter(inside).slice(0, MAX_FILES);
  const active = st.panes[st.focused]?.active ?? null;
  return { files, active: active && files.includes(active) ? active : null };
}

function save(root: string): void {
  void kv.set(key(root), snapshot(root)).catch(() => undefined);
}

/** Writes the session now (before the project closes: closing empties the editor). */
export function flushEditorSession(): void {
  clearTimeout(timer);
  const root = useWorkspaceStore.getState().current?.root;
  if (root && !restoring) save(root);
}

/** While closing, the editor empties: that is not a session to remember. */
export function holdEditorSession(on: boolean): void {
  held = on;
}

function parse(raw: unknown): EditorSession | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<EditorSession>;
  if (!Array.isArray(r.files)) return null;
  return {
    files: r.files.filter((f): f is string => typeof f === 'string').slice(0, MAX_FILES),
    active: typeof r.active === 'string' ? r.active : null,
  };
}

async function restore(root: string): Promise<void> {
  const s = parse(await kv.get(key(root)).catch(() => undefined));
  if (!s || s.files.length === 0) return;
  // Something already opened meanwhile (a file from the command line, a quick click): keep it.
  if (useEditorStore.getState().panes.some((p) => p.tabs.length > 0)) return;
  restoring = true;
  try {
    for (const f of s.files) {
      if (useWorkspaceStore.getState().current?.root !== root) return;
      if (!f.startsWith(`${root}/`)) continue;
      await openFile(f, { focus: false }).catch(() => undefined);
    }
    if (s.active && useWorkspaceStore.getState().current?.root === root) {
      await openFile(s.active, { focus: false }).catch(() => undefined);
    }
  } finally {
    restoring = false;
  }
}

let started = false;

/** Called once per page. */
export function startEditorSession(): () => void {
  if (started) return () => undefined;
  started = true;
  const unEditor = useEditorStore.subscribe((s, prev) => {
    if (s.panes === prev.panes && s.focused === prev.focused) return;
    if (held || restoring) return;
    const root = useWorkspaceStore.getState().current?.root;
    if (!root) return;
    clearTimeout(timer);
    timer = setTimeout(() => save(root), 400);
  });
  let lastRoot = useWorkspaceStore.getState().current?.root;
  if (lastRoot) void restore(lastRoot);
  const unWs = useWorkspaceStore.subscribe((s) => {
    const root = s.current?.root;
    if (root === lastRoot) return;
    lastRoot = root;
    held = false;
    if (root) void restore(root);
  });
  return () => {
    started = false;
    clearTimeout(timer);
    unEditor();
    unWs();
  };
}

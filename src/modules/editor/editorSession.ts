/**
 * Per-project editor session: the files open in each project (and which one was in front) are
 * remembered under `session.files.<project id>` and reopened the next time that project opens, so
 * every project tab comes back as it was after DevLite restarts.
 *
 * Cheap: one store subscription, a debounced write when the open tabs change, nothing read
 * until a project opens. Files that no longer exist are skipped quietly.
 */
import { kv } from '../../services/kv';
import { useWorkspaceStore } from '../../stores/workspace';
import { restoreDrafts, startDrafts } from './drafts';
import { openFile } from './editorApi';
import { openGivenFiles } from './openedFiles';
import { useEditorStore } from './editorStore';
import type { Workspace } from '../../types/ipc';

export interface EditorSession {
  files: string[];
  active: string | null;
}

/** By the project's id: the store refuses a path in a key. */
const key = (id: number): string => `session.files.${id}`;
const MAX_FILES = 30;

let timer: ReturnType<typeof setTimeout> | undefined;
let held = false;
let restoring = false;
/** A file was opened while the project was still coming back: to be remembered after that. */
let missed = false;

/** What to remember of the editor now (files under `root`, in tab order, no duplicates). */
export function snapshot(root: string): EditorSession {
  const st = useEditorStore.getState();
  const inside = (p: string): boolean => p.startsWith(`${root}/`);
  const files = [...new Set(st.panes.flatMap((p) => p.tabs))].filter(inside).slice(0, MAX_FILES);
  const active = st.panes[st.focused]?.active ?? null;
  return { files, active: active && files.includes(active) ? active : null };
}

function save({ id, root }: Workspace): void {
  void kv.set(key(id), snapshot(root)).catch((e: unknown) => console.warn('open files not remembered', e));
}

function saveSoon(project: Workspace): void {
  clearTimeout(timer);
  timer = setTimeout(() => save(project), 400);
}

/** Writes the session now (before the project closes: closing empties the editor). */
export function flushEditorSession(): void {
  clearTimeout(timer);
  const project = useWorkspaceStore.getState().current;
  if (project && !restoring) save(project);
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

/** The project's own files come back first; what was given from outside goes in front of them. */
let back: Promise<void> = Promise.resolve();
export const openGivenLater = (): Promise<void> => back.then(openGivenFiles);

async function reopen(project: Workspace): Promise<void> {
  back = restore(project).then(openGivenFiles);
  await back;
  // What was typed and not saved when DevLite ended without asking.
  const current = (): boolean => useWorkspaceStore.getState().current?.root === project.root;
  if (current()) await restoreDrafts(current);
}

async function restore(project: Workspace): Promise<void> {
  const { id, root } = project;
  restoring = true;
  missed = false;
  try {
    // A tab that slept comes back exactly as it was, not only with its files.
    if (await import('../../app/tabSleep').then((m) => m.wake(root))) return;
  } catch {
    // Not readable: open its files the usual way.
  } finally {
    restoring = false;
    if (missed && !held && useWorkspaceStore.getState().current?.root === root) saveSoon(project);
  }
  const s = parse(await kv.get(key(id)).catch(() => undefined));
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
    if (restoring) missed = true;
    if (held || restoring) return;
    const project = useWorkspaceStore.getState().current;
    if (project) saveSoon(project);
  });
  const open = useWorkspaceStore.getState().current;
  let lastRoot = open?.root;
  if (open) void reopen(open);
  const unWs = useWorkspaceStore.subscribe((s) => {
    const root = s.current?.root;
    if (root === lastRoot) return;
    lastRoot = root;
    held = false;
    clearTimeout(timer); // a late write would mix two projects' files
    if (s.current) void reopen(s.current);
  });
  const unDrafts = startDrafts();
  return () => {
    unDrafts();
    started = false;
    clearTimeout(timer);
    unEditor();
    unWs();
  };
}

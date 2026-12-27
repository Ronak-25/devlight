/** Lines marked to come back to. Kept per project; they move with the text as it is edited. */
import type { ChangeSet, Text } from '@codemirror/state';
import { create } from 'zustand';
import { kv } from '../../services/kv';
import { useWorkspaceStore } from '../../stores/workspace';
import { mapLines } from '../debug/breakpoints';

export interface Bookmark {
  /** From 1. */
  line: number;
  /** The line's text when it was marked, for the list. */
  text: string;
}
type Files = Readonly<Record<string, readonly Bookmark[]>>;

export const useBookmarks = create<{ files: Files }>()(() => ({ files: {} }));

const key = (id: number): string => `session.bookmarks.${id}`;
let loadedFor: number | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

function save(): void {
  clearTimeout(timer);
  const id = loadedFor;
  timer = setTimeout(() => {
    if (id !== null && id === loadedFor) void kv.set(key(id), useBookmarks.getState().files).catch(() => undefined);
  }, 400);
}

const isBookmark = (b: unknown): b is Bookmark => {
  const x = b as Bookmark | null;
  return typeof x === 'object' && x !== null && Number.isInteger(x.line) && x.line > 0 && typeof x.text === 'string';
};

export async function loadBookmarks(): Promise<void> {
  const id = useWorkspaceStore.getState().current?.id ?? null;
  if (id === loadedFor) return;
  loadedFor = id;
  useBookmarks.setState({ files: {} });
  if (id === null) return;
  const raw = await kv.get(key(id)).catch(() => undefined);
  if (loadedFor !== id || typeof raw !== 'object' || raw === null) return;
  const files = Object.fromEntries(Object.entries(raw).flatMap(([path, l]) => (Array.isArray(l) && l.some(isBookmark) ? [[path, l.filter(isBookmark)]] : [])));
  useBookmarks.setState((s) => ({ files: { ...files, ...s.files } }));
}

function put(path: string, list: readonly Bookmark[]): void {
  useBookmarks.setState((s) => {
    const files = { ...s.files };
    if (list.length > 0) files[path] = [...list].sort((a, b) => a.line - b.line);
    else delete files[path];
    return { files };
  });
  save();
}

export function toggleBookmark(path: string, line: number, text = ''): void {
  const list = useBookmarks.getState().files[path] ?? [];
  put(path, list.some((b) => b.line === line) ? list.filter((b) => b.line !== line) : [...list, { line, text: text.trim().slice(0, 200) }]);
}

export function clearBookmarks(): void {
  useBookmarks.setState({ files: {} });
  save();
}

export function moveBookmarks(path: string, changes: ChangeSet, before: Text, after: Text): void {
  const list = useBookmarks.getState().files[path];
  if (!list) return;
  const next = mapLines(list, changes, before, after);
  if (next.length !== list.length || next.some((b, i) => b !== list[i])) put(path, next);
}

export function renameBookmarks(from: string, to: string): void {
  const list = useBookmarks.getState().files[from];
  if (!list) return;
  put(from, []);
  put(to, list);
}

/** The one after this place, through the project's files and round again. */
export function nextBookmark(files: Files, at: { path: string; line: number } | null): { path: string; line: number } | null {
  const all = Object.keys(files)
    .sort()
    .flatMap((path) => files[path]!.map(({ line }) => ({ path, line })));
  const after = at && all.find((b) => b.path > at.path || (b.path === at.path && b.line > at.line));
  return after ?? all[0] ?? null;
}

const actions = (): Promise<typeof import('../editor/editorActions')> => import('../editor/editorActions');

/** ⌥⌘K */
export async function toggleBookmarkHere(): Promise<void> {
  const at = (await actions()).cursorPlace();
  if (at) toggleBookmark(at.path, at.line, at.state.doc.line(at.line).text);
}

/** ⌥⌘J */
export async function goToNextBookmark(): Promise<void> {
  const m = await actions();
  const at = m.cursorPlace();
  const next = nextBookmark(useBookmarks.getState().files, at && { path: at.path, line: at.line });
  if (next) await m.openFile(next.path, { line: next.line });
  else (await import('../../stores/notify')).notify('No bookmarks yet. ⌥⌘K marks the line the cursor is on.');
}

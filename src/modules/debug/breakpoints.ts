/** Where the program stops. Kept per project; the editor moves them with the lines as text is edited. */
import type { ChangeSet, Text } from '@codemirror/state';
import { create } from 'zustand';
import { kv } from '../../services/kv';
import { useWorkspaceStore } from '../../stores/workspace';

export interface Breakpoint {
  /** From 1. */
  line: number;
  /** Stops only when this is true. */
  condition?: string;
  /** Prints this instead of stopping; `{x}` is the value of x. */
  log?: string;
}

const DEBUGGABLE = new Set(['javascript', 'jsx', 'typescript', 'tsx', 'python', 'rust', 'c', 'cpp', 'swift']);
export const canDebug = (language: string): boolean => DEBUGGABLE.has(language);

export const useBreakpoints = create<{ files: Readonly<Record<string, readonly Breakpoint[]>> }>()(() => ({ files: {} }));

const key = (id: number): string => `session.breakpoints.${id}`;
let loadedFor: number | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

function save(): void {
  clearTimeout(timer);
  const id = loadedFor;
  timer = setTimeout(() => {
    if (id !== null && id === loadedFor) void kv.set(key(id), useBreakpoints.getState().files).catch(() => undefined);
  }, 400);
}

const isBreakpoint = (b: unknown): b is Breakpoint => {
  const x = b as Breakpoint | null;
  return typeof x === 'object' && x !== null && Number.isInteger(x.line) && x.line > 0 && ['undefined', 'string'].includes(typeof x.condition) && ['undefined', 'string'].includes(typeof x.log);
};

/** Reads the open project's, once. */
export async function loadBreakpoints(): Promise<void> {
  const id = useWorkspaceStore.getState().current?.id ?? null;
  if (id === loadedFor) return;
  loadedFor = id;
  useBreakpoints.setState({ files: {} });
  if (id === null) return;
  const raw = await kv.get(key(id)).catch(() => undefined);
  if (loadedFor !== id || typeof raw !== 'object' || raw === null) return;
  const files: Record<string, Breakpoint[]> = {};
  for (const [path, list] of Object.entries(raw)) {
    const good = Array.isArray(list) ? list.filter(isBreakpoint) : [];
    if (good.length > 0) files[path] = good;
  }
  useBreakpoints.setState((s) => ({ files: { ...files, ...s.files } }));
}

export function setFileBreakpoints(path: string, list: readonly Breakpoint[]): void {
  useBreakpoints.setState((s) => {
    const files = { ...s.files };
    if (list.length > 0) files[path] = [...list].sort((a, b) => a.line - b.line);
    else delete files[path];
    return { files };
  });
  save();
}

export const breakpointAt = (path: string, line: number): Breakpoint | undefined => useBreakpoints.getState().files[path]?.find((b) => b.line === line);

export function toggleBreakpoint(path: string, line: number): void {
  const list = useBreakpoints.getState().files[path] ?? [];
  setFileBreakpoints(path, list.some((b) => b.line === line) ? list.filter((b) => b.line !== line) : [...list, { line }]);
}

export function editBreakpoint(path: string, b: Breakpoint): void {
  const list = useBreakpoints.getState().files[path] ?? [];
  setFileBreakpoints(path, [...list.filter((x) => x.line !== b.line), b]);
}

export function clearBreakpoints(): void {
  useBreakpoints.setState({ files: {} });
  save();
}

/** The same places after an edit. */
export function mapLines<T extends { line: number }>(list: readonly T[], changes: ChangeSet, before: Text, after: Text): T[] {
  const out = new Map<number, T>();
  for (const b of list) {
    if (b.line > before.lines) continue;
    const { from, to } = before.line(b.line);
    // The line with its break was taken out: so is this.
    if (changes.touchesRange(from, to) === 'cover' && to > from) continue;
    // Behind what is typed at the line's start, so a new line above pushes it down.
    const line = after.lineAt(changes.mapPos(from, 1)).number;
    if (!out.has(line)) out.set(line, line === b.line ? b : { ...b, line });
  }
  return [...out.values()];
}

export function moveBreakpoints(path: string, changes: ChangeSet, before: Text, after: Text): void {
  const list = useBreakpoints.getState().files[path];
  if (!list) return;
  const next = mapLines(list, changes, before, after);
  if (next.length !== list.length || next.some((b, i) => b !== list[i])) setFileBreakpoints(path, next);
}

export function renameBreakpoints(from: string, to: string): void {
  const list = useBreakpoints.getState().files[from];
  if (!list) return;
  setFileBreakpoints(from, []);
  setFileBreakpoints(to, list);
}

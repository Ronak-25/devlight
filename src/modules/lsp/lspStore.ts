import { create } from 'zustand';

export type Severity = 'error' | 'warning' | 'info' | 'hint';

/** One problem, positions 0-based in UTF-16 units (LSP convention). */
export interface Problem {
  path: string;
  line: number;
  character: number;
  endLine: number;
  endCharacter: number;
  severity: Severity;
  message: string;
  source: string;
  code: string | null;
}

export type ServerState = 'starting' | 'ready' | 'missing' | 'crashed' | 'stopped';

export interface DocServer {
  serverId: string;
  state: ServerState;
  detail: string | null;
}

export interface ReferenceItem {
  path: string;
  line: number;
  character: number;
  preview: string;
}

interface LspState {
  /** Problems per origin ("lsp:<server>", "eslint", "tsc") and path. */
  problems: Record<string, Record<string, Problem[]>>;
  /** Language-server state per open document. */
  docServers: Record<string, DocServer>;
  /** Progress message per running server (e.g. "Indexing 40%"). */
  progress: Record<string, string>;
  references: { title: string; items: ReferenceItem[] } | null;
  checkRunning: string | null;
  lastCheck: { tool: string; summary: string; output: string } | null;
}

export const useLspStore = create<LspState>()(() => ({
  problems: {},
  docServers: {},
  progress: {},
  references: null,
  checkRunning: null,
  lastCheck: null,
}));

export function setProblems(origin: string, path: string, list: Problem[]): void {
  useLspStore.setState((s) => {
    const byPath = { ...(s.problems[origin] ?? {}) };
    if (list.length) byPath[path] = list;
    else delete byPath[path];
    return { problems: { ...s.problems, [origin]: byPath } };
  });
}

export function replaceOrigin(origin: string, byPath: Record<string, Problem[]>): void {
  useLspStore.setState((s) => ({ problems: { ...s.problems, [origin]: byPath } }));
}

export function clearOrigin(origin: string): void {
  useLspStore.setState((s) => {
    const problems = { ...s.problems };
    delete problems[origin];
    return { problems };
  });
}

export function setDocServer(path: string, value: DocServer | null): void {
  useLspStore.setState((s) => {
    const docServers = { ...s.docServers };
    if (value) docServers[path] = value;
    else delete docServers[path];
    return { docServers };
  });
}

export function setProgress(key: string, text: string | null): void {
  useLspStore.setState((s) => {
    const progress = { ...s.progress };
    if (text) progress[key] = text;
    else delete progress[key];
    return { progress };
  });
}

/** All problems for one path across origins. */
export function problemsFor(state: LspState, path: string): Problem[] {
  const out: Problem[] = [];
  for (const byPath of Object.values(state.problems)) out.push(...(byPath[path] ?? []));
  return out;
}

export function problemCounts(state: LspState): { errors: number; warnings: number } {
  let errors = 0;
  let warnings = 0;
  for (const byPath of Object.values(state.problems))
    for (const list of Object.values(byPath))
      for (const p of list) {
        if (p.severity === 'error') errors++;
        else if (p.severity === 'warning') warnings++;
      }
  return { errors, warnings };
}

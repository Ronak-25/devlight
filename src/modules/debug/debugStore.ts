import { create } from 'zustand';
import type { LaunchConfig } from './launchConfig';

export interface Frame {
  id: number;
  name: string;
  path: string | null;
  line: number;
  column: number;
}

export interface Variable {
  name: string;
  value: string;
  type?: string;
  /** Not 0: it holds others. */
  variablesReference: number;
}

export interface Scope {
  name: string;
  variablesReference: number;
  expensive?: boolean;
}

export interface ConsoleLine {
  id: number;
  kind: 'out' | 'err' | 'in' | 'result' | 'note';
  text: string;
}

interface DebugState {
  status: 'idle' | 'starting' | 'running' | 'stopped';
  name: string;
  /** Why it stopped, in a few words. */
  reason: string;
  threads: { id: number; name: string }[];
  thread: number | null;
  frames: Frame[];
  frame: number | null;
  scopes: Scope[];
  /** Goes up at every stop: values read before are out of date. */
  stops: number;
  console: ConsoleLine[];
  watch: string[];
  /** Also stop where an error is caught. */
  allErrors: boolean;
  configs: LaunchConfig[];
  /** The name of the one picked; null: the open file. */
  picked: string | null;
}

export const FRESH = { status: 'idle', name: '', reason: '', threads: [], thread: null, frames: [], frame: null, scopes: [] } as const satisfies Partial<DebugState>;

export const useDebugStore = create<DebugState>()(() => ({
  ...FRESH,
  threads: [],
  frames: [],
  scopes: [],
  stops: 0,
  console: [],
  watch: [],
  allErrors: false,
  configs: [],
  picked: null,
}));

const MAX_LINES = 2000;
let seq = 0;

/** Text as the program prints it: a line can come in pieces. */
export function say(kind: ConsoleLine['kind'], text: string): void {
  if (!text) return;
  useDebugStore.setState((s) => {
    const last = s.console[s.console.length - 1];
    if (last && last.kind === kind && (kind === 'out' || kind === 'err') && !last.text.endsWith('\n') && last.text.length < 10_000) {
      return { console: [...s.console.slice(0, -1), { ...last, text: last.text + text }] };
    }
    return { console: [...s.console, { id: ++seq, kind, text }].slice(-MAX_LINES) };
  });
}

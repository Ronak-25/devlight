import { invoke, isTauri } from '@tauri-apps/api/core';
import type { AppErrorKind, AppErrorPayload, CommandMap, CommandName } from '../types/ipc';

const KNOWN_KINDS: ReadonlySet<string> = new Set<AppErrorKind>([
  'Io',
  'PathOutsideWorkspace',
  'InvalidPath',
  'NotFound',
  'Database',
  'NoWorkspace',
  'Conflict',
  'Unsupported',
  'AlreadyExists',
  'Internal',
  'Git',
  'Db',
  'Http',
  'Ai',
]);

export class IpcError extends Error {
  readonly kind: AppErrorKind;

  constructor(payload: AppErrorPayload) {
    super(payload.message);
    this.name = 'IpcError';
    this.kind = payload.kind;
  }
}

function isAppErrorPayload(value: unknown): value is AppErrorPayload {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v['kind'] === 'string' && KNOWN_KINDS.has(v['kind']) && typeof v['message'] === 'string';
}

/** Normalises anything thrown by `invoke` into an `IpcError`. */
export function toIpcError(error: unknown): IpcError {
  if (error instanceof IpcError) return error;
  if (isAppErrorPayload(error)) return new IpcError(error);
  if (error instanceof Error) return new IpcError({ kind: 'Internal', message: error.message });
  return new IpcError({ kind: 'Internal', message: String(error) });
}

type ArgsTuple<K extends CommandName> =
  CommandMap[K]['args'] extends Record<string, never> ? [] : [args: CommandMap[K]['args']];

/** Calls that wait for their answer. */
let open = 0;
let onIdle: (() => void) | null = null;
/** While set, new calls wait for it. */
let held: { until: Promise<void>; release: () => void } | null = null;

/**
 * Before this page is closed by the backend: new calls wait, and the ones under way get their
 * answers. An answer to a page that is gone can take the whole app down with it (WebKit raises an
 * error for it). False: something still ran after `limitMs`.
 */
export async function holdCalls(limitMs = 2000): Promise<boolean> {
  if (!held) {
    let release = (): void => undefined;
    const until = new Promise<void>((done) => (release = done));
    held = { until, release };
  }
  if (open === 0) return true;
  return new Promise((done) => {
    const timer = setTimeout(() => {
      onIdle = null;
      done(false);
    }, limitMs);
    onIdle = () => {
      onIdle = null;
      clearTimeout(timer);
      done(true);
    };
  });
}

/** The page stays after all: the calls that waited go on. */
export function releaseCalls(): void {
  held?.release();
  held = null;
}

/** The one call made while the others are held: the page's goodbye. */
export function lastCall(command: 'project_page_sleep'): Promise<boolean> {
  return invoke<boolean>(command);
}

/** Typed wrapper around Tauri `invoke`. The only place in the frontend that talks to the backend. */
export async function call<K extends CommandName>(
  command: K,
  ...args: ArgsTuple<K>
): Promise<CommandMap[K]['result']> {
  while (held) await held.until;
  open++;
  try {
    return await invoke<CommandMap[K]['result']>(command, args[0]);
  } catch (error) {
    throw toIpcError(error);
  } finally {
    open--;
    if (open === 0) onIdle?.();
  }
}

export const runningInTauri = isTauri;

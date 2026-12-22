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

/** Typed wrapper around Tauri `invoke`. The only place in the frontend that talks to the backend. */
export async function call<K extends CommandName>(
  command: K,
  ...args: ArgsTuple<K>
): Promise<CommandMap[K]['result']> {
  try {
    return await invoke<CommandMap[K]['result']>(command, args[0]);
  } catch (error) {
    throw toIpcError(error);
  }
}

export const runningInTauri = isTauri;

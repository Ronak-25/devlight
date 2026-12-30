import { Channel } from '@tauri-apps/api/core';
import { call } from './ipc';
import type { RunTask, RuntimeReport, TaskStarted } from '../types/ipc';

function dataChannel(onData: (bytes: Uint8Array) => void): Channel<ArrayBuffer> {
  const channel = new Channel<ArrayBuffer>();
  channel.onmessage = (buf) => onData(new Uint8Array(buf));
  return channel;
}

export const terminalService = {
  /** `suggest`: the shell says with this id what is typed. `beside`: starts in the folder this terminal is in now. */
  create: (cols: number, rows: number, onData: (bytes: Uint8Array) => void, suggest: string | null, beside: number | null = null): Promise<number> =>
    call('terminal_create', { cwd: null, beside, cols, rows, suggest, onData: dataChannel(onData) }),
  write: (id: number, data: string): Promise<null> => call('terminal_write', { id, data }),
  resize: (id: number, cols: number, rows: number): Promise<null> => call('terminal_resize', { id, cols, rows }),
  /** Says (`terminal-idle`) when a command that runs now has ended. */
  watch: (on: boolean): Promise<null> => call('terminal_watch', { on }),
  /** Commands of the shell's history, newest first. */
  history: (): Promise<string[]> => call('terminal_history'),
  busy: (id: number): Promise<boolean> => call('terminal_busy', { id }),
  /** The file a program printed: from the terminal's folder, else the project's. */
  findFile: (id: number, path: string): Promise<string | null> => call('terminal_find_file', { id, path }),
  close: (id: number): Promise<null> => call('terminal_close', { id }),
  runtimes: (refresh: boolean): Promise<RuntimeReport> => call('runtime_list', { refresh }),
  tasks: (file: string | null): Promise<RunTask[]> => call('task_list', { file }),
  runTask: (
    taskId: string,
    file: string | null,
    cols: number,
    rows: number,
    onData: (bytes: Uint8Array) => void,
    suggest: string | null,
  ): Promise<TaskStarted> => call('task_run', { taskId, file, cols, rows, suggest, onData: dataChannel(onData) }),
};

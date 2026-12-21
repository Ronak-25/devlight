import { Channel } from '@tauri-apps/api/core';
import { call } from './ipc';
import type { RunTask, RuntimeReport, TaskStarted } from '../types/ipc';

function dataChannel(onData: (bytes: Uint8Array) => void): Channel<ArrayBuffer> {
  const channel = new Channel<ArrayBuffer>();
  channel.onmessage = (buf) => onData(new Uint8Array(buf));
  return channel;
}

export const terminalService = {
  create: (cols: number, rows: number, onData: (bytes: Uint8Array) => void, cwd: string | null = null): Promise<number> =>
    call('terminal_create', { cwd, cols, rows, onData: dataChannel(onData) }),
  write: (id: number, data: string): Promise<null> => call('terminal_write', { id, data }),
  resize: (id: number, cols: number, rows: number): Promise<null> => call('terminal_resize', { id, cols, rows }),
  busy: (id: number): Promise<boolean> => call('terminal_busy', { id }),
  close: (id: number): Promise<null> => call('terminal_close', { id }),
  runtimes: (refresh: boolean): Promise<RuntimeReport> => call('runtime_list', { refresh }),
  tasks: (file: string | null): Promise<RunTask[]> => call('task_list', { file }),
  runTask: (
    taskId: string,
    file: string | null,
    cols: number,
    rows: number,
    onData: (bytes: Uint8Array) => void,
  ): Promise<TaskStarted> => call('task_run', { taskId, file, cols, rows, onData: dataChannel(onData) }),
};

import { create } from 'zustand';
import { toIpcError } from '../services/ipc';

export type NoticeLevel = 'info' | 'error';

interface Notice {
  id: number;
  level: NoticeLevel;
  text: string;
}

interface NotifyState {
  current: Notice | null;
  dismiss: () => void;
}

let seq = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

export const useNotifyStore = create<NotifyState>()((set) => ({
  current: null,
  dismiss: () => set({ current: null }),
}));

/** Shows a message in the status bar. Info messages clear themselves; errors stay until dismissed or replaced. */
export function notify(text: string, level: NoticeLevel = 'info'): void {
  clearTimeout(timer);
  const id = ++seq;
  useNotifyStore.setState({ current: { id, level, text } });
  if (level === 'info') {
    timer = setTimeout(() => {
      if (useNotifyStore.getState().current?.id === id) useNotifyStore.setState({ current: null });
    }, 4000);
  }
}

export function notifyError(prefix: string, error: unknown): void {
  notify(`${prefix}: ${toIpcError(error).message}`, 'error');
}

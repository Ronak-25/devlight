import { create } from 'zustand';
import { toIpcError } from '../services/ipc';

export type NoticeLevel = 'info' | 'error';

export interface NoticeAction {
  label: string;
  run: () => void;
}

export interface Notice {
  id: number;
  level: NoticeLevel;
  text: string;
  actions: readonly NoticeAction[];
}

interface NotifyState {
  /** Said quietly, in the status bar. */
  current: Notice | null;
  /** Pop-ups in the corner, oldest first: errors, and messages with a button. */
  popups: readonly Notice[];
}

const QUIET_MS = 4_000;
const ACTION_MS = 10_000;
const MAX_POPUPS = 3;

let seq = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const leaving = new Map<number, ReturnType<typeof setTimeout>>();

export const useNotifyStore = create<NotifyState>()(() => ({ current: null, popups: [] }));

export function dismissNotice(id: number): void {
  clearTimeout(leaving.get(id));
  leaving.delete(id);
  useNotifyStore.setState((s) => ({
    current: s.current?.id === id ? null : s.current,
    popups: s.popups.filter((p) => p.id !== id),
  }));
}

function leaveSoon(id: number): void {
  clearTimeout(leaving.get(id));
  leaving.set(id, setTimeout(() => dismissNotice(id), ACTION_MS));
}

/** While the mouse is on a pop-up it stays. Errors stay anyway. */
export function holdNotice(notice: Notice, on: boolean): void {
  if (notice.level === 'error') return;
  if (on) clearTimeout(leaving.get(notice.id));
  else leaveSoon(notice.id);
}

/**
 * Says something. Plain messages show in the status bar for a moment. Errors, and messages with
 * a button, pop up in the corner; an error stays until it is closed.
 */
export function notify(text: string, level: NoticeLevel = 'info', actions: readonly NoticeAction[] = []): void {
  const notice: Notice = { id: ++seq, level, text, actions };
  if (level === 'info' && actions.length === 0) {
    clearTimeout(timer);
    useNotifyStore.setState({ current: notice });
    timer = setTimeout(() => dismissNotice(notice.id), QUIET_MS);
    return;
  }
  const { popups } = useNotifyStore.getState();
  // Said again: once is enough.
  const others = popups.filter((p) => p.text !== text);
  const kept = others.slice(Math.max(0, others.length + 1 - MAX_POPUPS));
  for (const p of popups) if (!kept.includes(p)) dismissNotice(p.id);
  useNotifyStore.setState({ popups: [...kept, notice] });
  if (level === 'info') leaveSoon(notice.id);
}

export function notifyError(prefix: string, error: unknown, actions?: readonly NoticeAction[]): void {
  notify(`${prefix}: ${toIpcError(error).message}`, 'error', actions);
}

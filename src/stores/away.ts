/** Telling the user, with a Mac notification, what ended while they were somewhere else. */
import { notifyUser } from '../services/dev';
import { terminalService } from '../services/terminal';
import { useSettingsStore } from '../modules/settings/settingsStore';
import { useTerminalStore } from '../modules/terminal/terminalStore';
import type { TerminalIdlePayload } from '../types/ipc';
import { useWorkspaceStore } from './workspace';
import { baseName } from '../utils/path';

/** Shorter than this, the user has only just looked away. */
const SHORT_MS = 3000;

/** The backend sends it only when this project is not in view. */
export function tell(title: string, body: string): void {
  if (!useSettingsStore.getState().notifications) return;
  const root = useWorkspaceStore.getState().current?.root;
  void notifyUser(title, root ? `${body} — ${baseName(root)}` : body).catch(() => undefined);
}

let left = 0;

export function onTerminalIdle({ id, name }: TerminalIdlePayload): void {
  const tab = useTerminalStore.getState().tabs.find((t) => t.id === id);
  if (tab && left > 0 && Date.now() - left > SHORT_MS) tell(`${name} has finished`, tab.title);
}

/** Commands are watched only while nobody looks at a project that has terminals. */
export function watchTerminals(): () => void {
  const leave = (): void => {
    if (left > 0 || !useSettingsStore.getState().notifications || !useTerminalStore.getState().tabs.some((t) => t.exitCode === undefined)) return;
    left = Date.now();
    void terminalService.watch(true).catch(() => undefined);
  };
  const back = (): void => {
    if (left === 0) return;
    left = 0;
    void terminalService.watch(false).catch(() => undefined);
  };
  const seen = (): void => (document.visibilityState === 'visible' ? back() : leave());
  window.addEventListener('blur', leave);
  window.addEventListener('focus', back);
  document.addEventListener('visibilitychange', seen);
  return () => {
    window.removeEventListener('blur', leave);
    window.removeEventListener('focus', back);
    document.removeEventListener('visibilitychange', seen);
  };
}

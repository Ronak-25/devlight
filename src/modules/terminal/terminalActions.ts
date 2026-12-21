import { terminalService } from '../../services/terminal';
import { askChoice } from '../../stores/dialog';
import { notifyError } from '../../stores/notify';
import { setBottomView } from '../../stores/ui';
import { useLayoutStore } from '../../stores/layout';
import { useSettingsStore } from '../settings/settingsStore';
import type { RunTask } from '../../types/ipc';
import type { XtermInstance } from './xterm';
import { addTab, markExited, removeTab, setActiveTerminal, useTerminalStore } from './terminalStore';

/** xterm instances live outside React so hidden tabs keep their screen and scrollback. */
const instances = new Map<number, XtermInstance>();
let xtermModule: Promise<typeof import('./xterm')> | undefined;
let counter = 0;

const loadXterm = (): Promise<typeof import('./xterm')> => (xtermModule ??= import('./xterm'));

export function terminalInstance(id: number): XtermInstance | undefined {
  return instances.get(id);
}

function showPanel(): void {
  const layout = useLayoutStore.getState();
  if (!layout.visible.bottom) layout.toggle('bottom');
  setBottomView('terminal');
}

/**
 * Creates the xterm view first so no early output is lost, then starts the backend session.
 * `start` receives the output sink and returns the backend id.
 */
async function open(
  title: string,
  start: (onData: (bytes: Uint8Array) => void) => Promise<{ id: number; title?: string }>,
): Promise<number | null> {
  const { createXterm } = await loadXterm();
  const inst = createXterm(useSettingsStore.getState().fontSize);
  const queued: Uint8Array[] = [];
  let ready = false;
  const onData = (bytes: Uint8Array): void => {
    if (ready) inst.term.write(bytes);
    else queued.push(bytes);
  };
  let id: number;
  try {
    const started = await start(onData);
    id = started.id;
    title = started.title ?? title;
  } catch (e) {
    inst.term.dispose();
    notifyError('Could not start the terminal', e);
    return null;
  }
  instances.set(id, inst);
  ready = true;
  for (const chunk of queued) inst.term.write(chunk);
  inst.term.onData((data) => {
    void terminalService.write(id, data).catch(() => undefined);
  });
  inst.term.onResize(({ cols, rows }) => {
    void terminalService.resize(id, cols, rows).catch(() => undefined);
  });
  addTab({ id, title });
  showPanel();
  return id;
}

export function newTerminal(): Promise<number | null> {
  counter += 1;
  return open(`Terminal ${counter}`, async (onData) => ({ id: await terminalService.create(80, 24, onData) }));
}

export function runTask(task: RunTask, file: string | null): Promise<number | null> {
  return open(task.label, async (onData) => {
    const started = await terminalService.runTask(task.id, file, 80, 24, onData);
    return { id: started.terminalId, title: started.label };
  });
}

/** Opens the panel on the terminal view, creating a terminal if there is none, and focuses it. */
export async function focusOrCreateTerminal(): Promise<void> {
  const { active, tabs } = useTerminalStore.getState();
  showPanel();
  const id = active ?? tabs[0]?.id ?? (await newTerminal());
  if (id === null || id === undefined) return;
  setActiveTerminal(id);
  requestAnimationFrame(() => instances.get(id)?.term.focus());
}

/** Asks before closing a terminal whose foreground program is still running. */
export async function closeTerminal(id: number): Promise<void> {
  const tab = useTerminalStore.getState().tabs.find((t) => t.id === id);
  if (tab && tab.exitCode === undefined && (await terminalService.busy(id).catch(() => false))) {
    const choice = await askChoice({
      title: `"${tab.title}" is still running a program.`,
      message: 'Closing the terminal stops it and every process it started.',
      choices: [
        { id: 'cancel', label: 'Cancel' },
        { id: 'close', label: 'Close Terminal', danger: true, primary: true },
      ],
    });
    if (choice !== 'close') return;
  }
  dispose(id);
  removeTab(id);
  try {
    await terminalService.close(id);
  } catch (e) {
    notifyError('Could not close the terminal', e);
  }
}

function dispose(id: number): void {
  const inst = instances.get(id);
  instances.delete(id);
  inst?.term.dispose();
  inst?.element.remove();
}

export function handleTerminalExit(id: number, code: number | null): void {
  const inst = instances.get(id);
  if (!inst) return;
  markExited(id, code);
  inst.term.write(`\r\n\x1b[2m[process exited${code === null ? '' : ` with code ${code}`}]\x1b[0m\r\n`);
}

/** How many open terminals are running a foreground program (for quit / folder-switch prompts). */
export async function busyTerminalCount(): Promise<number> {
  const live = useTerminalStore.getState().tabs.filter((t) => t.exitCode === undefined);
  const busy = await Promise.all(live.map((t) => terminalService.busy(t.id).catch(() => false)));
  return busy.filter(Boolean).length;
}

/** Confirms closing every terminal when some are busy. Returns false to cancel. */
export async function confirmCloseTerminals(action: string): Promise<boolean> {
  const n = await busyTerminalCount();
  if (n === 0) return true;
  const choice = await askChoice({
    title: `${n === 1 ? 'A terminal is' : `${n} terminals are`} still running a program.`,
    message: `${action} stops ${n === 1 ? 'it' : 'them'} and every process ${n === 1 ? 'it' : 'they'} started.`,
    choices: [
      { id: 'cancel', label: 'Cancel' },
      { id: 'go', label: action, danger: true, primary: true },
    ],
  });
  return choice === 'go';
}

/** Drops every frontend terminal (the backend closes its sessions with the workspace / app). */
export function resetTerminals(): void {
  for (const id of [...instances.keys()]) dispose(id);
  useTerminalStore.setState({ tabs: [], active: null });
  counter = 0;
}

export function applyTerminalFontSize(size: number): void {
  for (const inst of instances.values()) {
    inst.term.options.fontSize = size;
    inst.fit.fit();
  }
}

export async function applyTerminalTheme(): Promise<void> {
  if (instances.size === 0) return;
  const { currentTheme } = await loadXterm();
  const theme = currentTheme();
  for (const inst of instances.values()) inst.term.options.theme = theme;
}

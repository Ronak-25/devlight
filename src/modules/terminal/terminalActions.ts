import { terminalService } from '../../services/terminal';
import { askChoice } from '../../stores/dialog';
import { notifyError } from '../../stores/notify';
import { setBottomView, useUiStore } from '../../stores/ui';
import { useLayoutStore } from '../../stores/layout';
import { useSettingsStore } from '../settings/settingsStore';
import { isMacPlatform } from '../../utils/shortcuts';
import { addLinks } from './termLinks';
import type { RunTask } from '../../types/ipc';
import type { XtermInstance } from './xterm';
import { addTab, markExited, removeTab, setActiveTerminal, setFinding, useTerminalStore } from './terminalStore';

/** xterm instances live outside React so hidden tabs keep their screen and scrollback. */
const instances = new Map<number, XtermInstance>();
let xtermModule: Promise<typeof import('./xterm')> | undefined;
let counter = 0;

/** ⌘F; elsewhere Ctrl+F belongs to the shell, so ⇧ comes with it. */
const isFind = (e: KeyboardEvent): boolean => e.code === 'KeyF' && !e.altKey && (isMacPlatform() ? e.metaKey && !e.ctrlKey && !e.shiftKey : e.ctrlKey && e.shiftKey);

const loadXterm = (): Promise<typeof import('./xterm')> => (xtermModule ??= import('./xterm'));

const loadSuggestions = (): Promise<typeof import('./suggestView')> => import('./suggestView');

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
async function open(title: string, start: (onData: (bytes: Uint8Array) => void, said: string | null) => ReturnType<Start>, beside: number | null = null, show = true): Promise<number | null> {
  // Goes with what the shell says is typed, so that nothing a program prints is taken for it.
  const said = useSettingsStore.getState().suggestCommands ? crypto.randomUUID().replaceAll('-', '') : null;
  const made = await create((onData) => start(onData, said));
  if (!made) return null;
  const { id, inst } = made;
  const suggestions = said ? new (await loadSuggestions()).Suggestions(inst.term, inst.element, said, (text) => void terminalService.write(id, text).catch(() => undefined)) : null;
  inst.term.attachCustomKeyEventHandler((e) => {
    if (suggestions?.key(e)) {
      e.preventDefault();
      return false;
    }
    if (!isFind(e)) return true;
    if (e.type === 'keydown') setFinding(id);
    e.preventDefault();
    return false;
  });
  // Clicked, or reached with the keyboard: in a split, the one that Kill and Split act on.
  inst.element.addEventListener('focusin', () => {
    if (useTerminalStore.getState().active !== id) setActiveTerminal(id);
  });
  addTab({ id, title: made.title ?? title }, beside);
  if (show) showPanel();
  return id;
}

type Start = (onData: (bytes: Uint8Array) => void) => Promise<{ id: number; title?: string }>;

/** `onWord`: what DevLite's hooks send through the terminal (OSC 777), which nothing shows. */
async function create(start: Start, onWord?: (word: string) => void): Promise<{ id: number; inst: XtermInstance; title?: string } | null> {
  const { createXterm } = await loadXterm();
  const inst = createXterm(useSettingsStore.getState().fontSize);
  if (onWord) {
    inst.term.parser.registerOscHandler(777, (data) => {
      const word = /^notify;DevLite;(\w+)$/.exec(data)?.[1];
      if (word) onWord(word);
      return true;
    });
  }
  const queued: Uint8Array[] = [];
  let ready = false;
  const onData = (bytes: Uint8Array): void => {
    if (ready) inst.term.write(bytes);
    else queued.push(bytes);
  };
  let started: { id: number; title?: string };
  try {
    started = await start(onData);
  } catch (e) {
    inst.term.dispose();
    notifyError('Could not start the terminal', e);
    return null;
  }
  const { id } = started;
  instances.set(id, inst);
  addLinks(inst.term, () => (instances.has(id) ? id : null));
  ready = true;
  for (const chunk of queued) inst.term.write(chunk);
  inst.term.onData((data) => {
    void terminalService.write(id, data).catch(() => undefined);
  });
  inst.term.onResize(({ cols, rows }) => {
    void terminalService.resize(id, cols, rows).catch(() => undefined);
  });
  return { ...started, inst };
}

/** Programs shown outside the terminal panel (Claude Code), and who to tell when one ends. */
const embedded = new Map<number, (code: number | null) => void>();

export const embeddedCount = (): number => embedded.size;

export async function openEmbedded(start: Start, onExit: (code: number | null) => void, onWord: (word: string) => void): Promise<number | null> {
  const made = await create(start, onWord);
  if (!made) return null;
  embedded.set(made.id, onExit);
  return made.id;
}

/** What is selected in the terminal the keyboard is in; not in Claude Code's own. */
export function terminalSelection(): string | null {
  for (const [id, { element, term }] of instances) {
    if (!embedded.has(id) && element.contains(document.activeElement) && term.hasSelection()) return term.getSelection();
  }
  return null;
}

/** Ends it, if it still runs, and frees its screen. */
export async function closeEmbedded(id: number): Promise<void> {
  embedded.delete(id);
  dispose(id);
  await terminalService.close(id).catch(() => undefined);
}

export function newTerminal(show = true): Promise<number | null> {
  counter += 1;
  return open(`Terminal ${counter}`, async (onData, said) => ({ id: await terminalService.create(80, 24, onData, said) }), null, show);
}

let first: Promise<number | null> | null = null;

/** The panel is open on Terminal with none in it: starts one. Asked twice at once, it is still
 * one, and it does not call the reader back who has gone to another view. */
export function ensureTerminal(): Promise<number | null> {
  const open = useTerminalStore.getState().tabs[0]?.id;
  if (open !== undefined) return Promise.resolve(open);
  first ??= newTerminal(false).finally(() => (first = null));
  return first;
}

/** Opens a terminal right of `id` (the one in front if not given), in the same folder. */
export function splitTerminal(id = useTerminalStore.getState().active): Promise<number | null> {
  if (id === null) return newTerminal();
  counter += 1;
  return open(`Terminal ${counter}`, async (onData, said) => ({ id: await terminalService.create(80, 24, onData, said, id) }), id);
}

export function runTask(task: RunTask, file: string | null): Promise<number | null> {
  return open(task.label, async (onData, said) => {
    const started = await terminalService.runTask(task.id, file, 80, 24, onData, said);
    return { id: started.terminalId, title: started.label };
  });
}

/** Opens the panel on the terminal view, creating a terminal if there is none, and focuses it. */
export async function focusOrCreateTerminal(): Promise<void> {
  const { active, tabs } = useTerminalStore.getState();
  showPanel();
  const id = active ?? tabs[0]?.id ?? (await ensureTerminal());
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
  // The last one is gone, and the panel with it, as in VS Code.
  const { visible, toggle } = useLayoutStore.getState();
  if (useTerminalStore.getState().tabs.length === 0 && visible.bottom && useUiStore.getState().bottom === 'terminal') toggle('bottom');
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
  const told = embedded.get(id);
  embedded.delete(id);
  if (told) {
    told(code);
    return;
  }
  markExited(id, code);
  inst.term.write(`\r\n\x1b[2m[process exited${code === null ? '' : ` with code ${code}`}]\x1b[0m\r\n`);
}

/** How many open terminals are running a foreground program (for quit / folder-switch prompts). */
export async function busyTerminalCount(): Promise<number> {
  const live = useTerminalStore.getState().tabs.filter((t) => t.exitCode === undefined);
  const busy = await Promise.all(live.map((t) => terminalService.busy(t.id).catch(() => false)));
  return busy.filter(Boolean).length + embedded.size;
}

/** Confirms closing every terminal when some are busy. Returns false to cancel. */
export async function confirmCloseTerminals(action: string): Promise<boolean> {
  const n = await busyTerminalCount();
  if (n === 0) return true;
  const choice = await askChoice({
    title: n === embedded.size ? 'Claude Code is still open.' : `${n === 1 ? 'A terminal is' : `${n} terminals are`} still running a program.`,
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
  embedded.clear();
  useTerminalStore.setState({ tabs: [], active: null, finding: null });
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

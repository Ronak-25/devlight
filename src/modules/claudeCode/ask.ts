/** Giving Claude Code something from the editor, a terminal, a failed test or a problem. */
import { useLayoutStore } from '../../stores/layout';
import { notify } from '../../stores/notify';
import { useWorkspaceStore } from '../../stores/workspace';
import { isWithin, relativeTo } from '../../utils/path';
import { activeContext } from '../editor/editorApi';
import { useEditorStore } from '../editor/editorStore';
import { terminalService } from '../../services/terminal';
import { terminalInstance, terminalSelection } from '../terminal/terminalActions';
import { loadCodeSettings, markTyped, openChat, useCodeStore, type CodeSession } from './codeStore';

const MAX_CHARS = 20_000;
const MAX_ERROR = 4000;
/** It may ask first whether to trust the folder. */
const READY_MS = 90_000;
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text);
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const get = (id: number): CodeSession | undefined => useCodeStore.getState().sessions.find((x) => x.id === id && x.code === undefined);

const relative = (path: string): string => {
  const root = useWorkspaceStore.getState().current?.root;
  return root && isWithin(path, root) ? relativeTo(path, root) : path;
};

/** The place as Claude Code reads it: `@src/a.ts#L10-20`. */
export function place(path: string, from?: number, to = from): string {
  const file = relative(path);
  const lines = from === undefined ? '' : `#L${from}${to !== undefined && to !== from ? `-${to}` : ''}`;
  // A space would end it.
  return /\s/.test(file) ? `${file}${from === undefined ? '' : ` line ${from}${to !== from ? `–${to}` : ''}`}` : `@${file}${lines}`;
}

const fenced = (text: string, language = ''): string => {
  const ticks = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${ticks}${language}\n${cut(text.replace(/\n$/, ''), MAX_CHARS)}\n${ticks}`;
};

/** Until its input is there. False: it ended, was closed, or takes too long. */
async function ready(id: number): Promise<boolean> {
  for (const end = Date.now() + READY_MS; Date.now() < end; ) {
    const s = get(id);
    if (!s) return false;
    // Set by the input itself; the question whether to trust the folder comes before `ready`.
    if (s.state !== 'starting' && terminalInstance(id)?.term.modes.bracketedPasteMode) return true;
    await wait(150);
  }
  notify('Claude Code is not ready yet. Send this again when it is.', 'error');
  return false;
}

/** Puts `text` in the open chat, or a new one. `submit`: asks at once, when that is safe. */
async function give(text: string, submit: boolean): Promise<void> {
  useLayoutStore.getState().showRight('code');
  await loadCodeSettings();
  const { sessions, shown } = useCodeStore.getState();
  const running = sessions.filter((x) => x.code === undefined);
  const open = running.find((x) => x.id === shown) ?? running[running.length - 1];
  if (!open && submit) {
    await openChat(null, text);
    return;
  }
  const id = open?.id ?? (await openChat(null));
  if (id === null) return;
  useCodeStore.setState({ shown: id, review: false });
  if (!(await ready(id))) return;
  const s = get(id);
  const inst = terminalInstance(id);
  if (!s || !inst) return;
  if (s.state === 'asks') {
    notify('Claude is waiting for your answer. Answer it first, then send this again.', 'error');
    return;
  }
  inst.term.paste(submit ? text : `${text} `);
  inst.term.focus();
  // Return only into an empty, resting input: never over a question, or with half a sentence of the user's.
  if (submit && s.state === 'ready' && !s.typed) {
    await wait(200);
    if (get(id)?.state === 'ready') {
      await terminalService.write(id, '\r').catch(() => undefined);
      return;
    }
  }
  markTyped(id);
  if (submit) notify('Added to your chat. Press Return there to send it.');
}

/** ⌥⌘L: the selection in the terminal or the editor, else the whole file. */
export async function sendToClaude(): Promise<void> {
  const printed = terminalSelection();
  if (printed?.trim()) {
    await give(`From the terminal:\n${fenced(printed)}\n`, false);
    return;
  }
  const at = activeContext();
  if (!at) {
    notify('Open a file, or select text in a terminal, to send it to Claude Code.');
    return;
  }
  const { path, selection: sel } = at;
  // What is typed but not saved is not in the file Claude reads.
  const unsaved = useEditorStore.getState().meta[path]?.dirty === true;
  if (sel && (unsaved || /\s/.test(relative(path)))) {
    await give(`${relative(path)}, line ${sel.startLine}${sel.endLine === sel.startLine ? '' : `–${sel.endLine}`}:\n${fenced(sel.text, at.languageId)}\n`, false);
  } else await give(sel ? place(path, sel.startLine, sel.endLine) : place(path), false);
}

export const fixTest = (t: { name: string; file: string; line: number | null; message: string }): Promise<void> =>
  give(`This test fails. Find the cause and fix it.\n\n${t.name}\n${place(t.file, t.line ?? undefined)}\n\n${cut(t.message.trim(), MAX_ERROR)}`, true);

export const fixProblem = (p: { path: string; line: number; message: string; source: string }): Promise<void> =>
  give(`Fix this problem in ${place(p.path, p.line + 1)}\n\n${p.source ? `${p.source}: ` : ''}${cut(p.message.trim(), MAX_ERROR)}`, true);

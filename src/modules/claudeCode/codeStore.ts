import { create } from 'zustand';
import { claudeCodeService } from '../../services/dev';
import { kv } from '../../services/kv';
import { askChoice } from '../../stores/dialog';
import { tell } from '../../stores/away';
import { closeEmbedded, openEmbedded, terminalInstance } from '../terminal/terminalActions';
import { refreshChanges } from './changes';

/** One Claude Code that is running, or has ended with something to read. */
export interface CodeSession {
  /** Its terminal's. */
  id: number;
  /** The chat it is in: the same id as in Claude Code's own list. */
  chat: string;
  title: string;
  remote: boolean;
  /** What it is doing, as its hooks say. `starting`: not taking input yet (or it asks to trust the folder). */
  state: 'starting' | 'ready' | 'works' | 'asks';
  /** Something was typed or put in its input, and not sent yet. */
  typed: boolean;
  /** How it ended; undefined while it runs. */
  code?: number | null;
}

interface CodeState {
  sessions: CodeSession[];
  /** The one shown; null: the list of chats. */
  shown: number | null;
  /** New chats can also be used from claude.ai and the phone app. */
  remote: boolean;
  starting: boolean;
  /** The files Claude changed, in place of the chat. */
  review: boolean;
}

export const useCodeStore = create<CodeState>()(() => ({ sessions: [], shown: null, remote: false, starting: false, review: false }));

const KEY = 'settings.claudeCode';
let loaded: Promise<void> | null = null;
export const loadCodeSettings = (): Promise<void> =>
  (loaded ??= kv.get(KEY).then(
    (v) => useCodeStore.setState({ remote: (v as { remote?: unknown } | undefined)?.remote === true }),
    () => undefined,
  ));

export function setRemote(remote: boolean): void {
  useCodeStore.setState({ remote });
  void kv.set(KEY, { remote }).catch(() => undefined);
}

const change = (id: number, patch: Partial<CodeSession>): void =>
  useCodeStore.setState((s) => ({ sessions: s.sessions.map((x) => (x.id === id ? { ...x, ...patch } : x)) }));
export const markTyped = (id: number): void => change(id, { typed: true });

/** A word from DevLite's hooks in Claude Code (claude_changes.rs), sent through its terminal. */
function onWord(id: number, word: string): void {
  const session = useCodeStore.getState().sessions.find((x) => x.id === id);
  if (!session) return;
  if (word === 'works') {
    change(id, { state: 'works', typed: false });
    return;
  }
  if (word === 'asks') {
    if (session.state === 'asks') return; // it says so again after some seconds
    change(id, { state: 'asks' });
    tell('Claude needs your answer', session.title);
    return;
  }
  if (word !== 'ready' && word !== 'done' && word !== 'failed') return;
  change(id, { state: 'ready' });
  if (word === 'done') tell('Claude has finished', session.title);
  if (word === 'failed') tell('Claude stopped with an error', session.title);
  void refreshChanges();
}

function listen(id: number, early: readonly string[]): void {
  const inst = terminalInstance(id);
  const touched = (): void => {
    if (!useCodeStore.getState().sessions.find((x) => x.id === id)?.typed) markTyped(id);
  };
  inst?.term.onKey(touched);
  for (const type of ['paste', 'drop'] as const) inst?.element.addEventListener(type, touched, true);
  for (const w of early) onWord(id, w);
}

/**
 * A new chat, or one from before; one that is open already comes to the front. `prompt`: asked
 * at once. The terminal it runs in, or null.
 */
export async function openChat(past: { id: string; title: string } | null, prompt: string | null = null): Promise<number | null> {
  const s = useCodeStore.getState();
  const open = past && s.sessions.find((x) => x.chat === past.id && x.code === undefined);
  if (open) {
    useCodeStore.setState({ shown: open.id, review: false });
    return open.id;
  }
  if (s.starting) return null;
  useCodeStore.setState({ starting: true });
  const chat = past?.id ?? crypto.randomUUID();
  const { remote } = s;
  let ended: { code: number | null } | null = null;
  let id: number | null = null;
  const early: string[] = [];
  const onExit = (code: number | null): void => {
    ended = { code };
    if (id !== null) onEnd(id, code);
  };
  id = await openEmbedded(async (onData) => ({ id: await claudeCodeService.start(past?.id ?? null, past ? null : chat, remote, prompt, onData) }), onExit, (word) => {
    if (id === null) early.push(word);
    else onWord(id, word);
  });
  useCodeStore.setState((now) =>
    id === null ? { starting: false } : { starting: false, shown: id, review: false, sessions: [...now.sessions, { id, chat, title: past?.title ?? prompt?.split('\n', 1)[0]?.slice(0, 80) ?? 'New chat', remote, state: 'starting', typed: false }] },
  );
  if (id !== null) listen(id, early);
  if (id !== null && ended) onEnd(id, (ended as { code: number | null }).code);
  return id;
}

/** Left with /exit: back to the list. Ended by itself: what it said stays to be read. */
function onEnd(id: number, code: number | null): void {
  if (code === 0) {
    drop(id);
    void closeEmbedded(id);
  } else useCodeStore.setState((s) => ({ sessions: s.sessions.map((x) => (x.id === id ? { ...x, code } : x)) }));
}

const drop = (id: number): void => useCodeStore.setState((s) => ({ sessions: s.sessions.filter((x) => x.id !== id), shown: s.shown === id ? null : s.shown }));

export async function endChat(session: CodeSession): Promise<void> {
  if (session.code === undefined) {
    const choice = await askChoice({
      title: 'Close this chat?',
      message: 'Claude Code stops what it is doing. The chat is kept, and you can open it again from the list.',
      choices: [
        { id: 'cancel', label: 'Cancel' },
        { id: 'close', label: 'Close Chat', primary: true },
      ],
    });
    if (choice !== 'close') return;
  }
  drop(session.id);
  await closeEmbedded(session.id);
}

/** The project was closed; the backend ends its programs. */
export const resetCode = (): void => useCodeStore.setState({ sessions: [], shown: null, starting: false, review: false });

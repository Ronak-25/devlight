import { create } from 'zustand';
import { kv } from '../../services/kv';

/** Queries that were run, newest first; kept on this Mac between starts. */
export interface PastQuery {
  /** The connection's id. */
  on: number;
  text: string;
  at: number;
}

const KEY = 'session.dbHistory';
const MAX = 100;
const MAX_CHARS = 2000;

export const useDbHistory = create<{ list: PastQuery[] }>()(() => ({ list: [] }));

/** Statements that set or compare a password are not written down. */
const SECRET = /identified\s+(by|with)|passwor[dt]\b["'`]?\s*(=|:|to\b|'|")|\bpwd["'`]?\s*[:=]|createuser|\bset\s+password/i;

export function parseHistory(raw: unknown): PastQuery[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((q): q is PastQuery => typeof q === 'object' && q !== null && typeof q.on === 'number' && typeof q.text === 'string' && typeof q.at === 'number')
    .slice(0, MAX);
}

export function withQuery(list: readonly PastQuery[], q: PastQuery): PastQuery[] {
  const text = q.text.trim();
  if (!text || text.length > MAX_CHARS || SECRET.test(text)) return [...list];
  return [{ ...q, text }, ...list.filter((x) => x.on !== q.on || x.text !== text)].slice(0, MAX);
}

/** Read again before each change: another project tab may have added to it. */
async function change(next: (list: PastQuery[]) => PastQuery[]): Promise<void> {
  const list = next(parseHistory(await kv.get(KEY).catch(() => undefined)));
  useDbHistory.setState({ list });
  await kv.set(KEY, list).catch(() => undefined);
}

let queue: Promise<void> = Promise.resolve();
const inTurn = (next: (list: PastQuery[]) => PastQuery[]): Promise<void> => (queue = queue.then(() => change(next)));

export const remember = (on: number, text: string): Promise<void> => inTurn((l) => withQuery(l, { on, text, at: Date.now() }));
export const forget = (on: number): Promise<void> => inTurn((l) => l.filter((q) => q.on !== on));
export async function loadHistory(): Promise<void> {
  await queue;
  useDbHistory.setState({ list: parseHistory(await kv.get(KEY).catch(() => undefined)) });
}

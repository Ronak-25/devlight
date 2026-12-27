/** The TODO and FIXME notes in the project's code. Looked for only while their list is open. */
import { searchService } from '../../services/search';
import type { SearchEvent, SearchMatch } from '../../types/ipc';
import { useSearchStore } from '../search/searchStore';

export type Tag = 'TODO' | 'FIXME' | 'HACK' | 'XXX';
export interface Todo {
  path: string;
  relPath: string;
  line: number;
  tag: Tag;
  /** What the note says, without the comment around it. */
  text: string;
}

const QUERY = '\\b(TODO|FIXME|HACK|XXX)\\b';
const TAG = /\b(TODO|FIXME|HACK|XXX)\b/;

export function readTodo(m: SearchMatch): Todo | null {
  const hit = TAG.exec(m.preview.slice(m.previewOffset)) ?? TAG.exec(m.preview);
  if (!hit) return null;
  const rest = m.preview.slice((TAG.exec(m.preview.slice(m.previewOffset)) ? m.previewOffset : 0) + hit.index + hit[0].length);
  const text = rest
    .replace(/^\s*\(([^)]*)\)\s*:?\s*/, '$1: ')
    .replace(/^[\s:\-–]+/, '')
    .replace(/\s*(\*\/|-->|\*\}|#\})\s*\}?\s*$/, '')
    .trim();
  return { path: m.path, relPath: m.relPath, line: m.line, tag: hit[1] as Tag, text };
}

export interface Found {
  items: Todo[];
  truncated: boolean;
  /** A search in the sidebar took its place. */
  stopped: boolean;
}

export async function findTodos(): Promise<Found> {
  // One search at a time runs in a project: the user's own goes first.
  if (useSearchStore.getState().running) {
    await new Promise<void>((done) => {
      const stop = useSearchStore.subscribe((s) => {
        if (s.running) return;
        stop();
        done();
      });
    });
  }
  const out: Found = { items: [], truncated: false, stopped: false };
  let error: string | null = null;
  const seen = new Set<string>();
  // The results can come after the call's own answer: `done` is the end.
  await new Promise<void>((done, fail) => {
    const onEvent = (e: SearchEvent): void => {
      if (e.type === 'done') {
        out.truncated = e.truncated;
        out.stopped = e.cancelled;
        error = e.error;
        done();
        return;
      }
      for (const m of e.items) {
        const t = readTodo(m);
        const id = `${m.path}\n${m.line}`;
        if (!t || seen.has(id)) continue;
        seen.add(id);
        out.items.push(t);
      }
    };
    searchService.searchText({ query: QUERY, caseSensitive: true, wholeWord: false, regex: true }, onEvent).catch(fail);
  });
  if (error) throw new Error(error);
  return out;
}

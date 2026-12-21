import { create } from 'zustand';
import { searchService } from '../../services/search';
import { notifyError } from '../../stores/notify';
import type { SearchMatch, SearchOptions } from '../../types/ipc';

export interface FileResult {
  path: string;
  relPath: string;
  matches: SearchMatch[];
}

interface SearchState {
  options: SearchOptions;
  running: boolean;
  files: FileResult[];
  total: number;
  filesSearched: number;
  truncated: boolean;
  error: string | null;
  collapsed: Record<string, boolean>;
  /** The query the shown results belong to (null before any search), so the view can tell
   * "no results" apart from "not searched yet". */
  searched: string | null;
}

export const useSearchStore = create<SearchState>()(() => ({
  options: { query: '', caseSensitive: false, wholeWord: false, regex: false },
  running: false,
  files: [],
  total: 0,
  filesSearched: 0,
  truncated: false,
  error: null,
  collapsed: {},
  searched: null,
}));

/** Delay after the last keystroke before a search starts while typing. */
export const SEARCH_DEBOUNCE_MS = 300;
let pending: ReturnType<typeof setTimeout> | undefined;

/** Search as the user types: (re)starts the search once typing pauses. */
export function scheduleSearch(): void {
  clearTimeout(pending);
  pending = setTimeout(() => {
    pending = undefined;
    void runSearch();
  }, SEARCH_DEBOUNCE_MS);
}

let generation = 0;

export function setSearchOptions(patch: Partial<SearchOptions>): void {
  useSearchStore.setState((s) => ({ options: { ...s.options, ...patch } }));
}

export function toggleCollapsed(path: string): void {
  useSearchStore.setState((s) => ({ collapsed: { ...s.collapsed, [path]: !s.collapsed[path] } }));
}

/** Appends a batch of matches, grouping consecutive matches by file (results arrive file by file). */
export function mergeMatches(files: readonly FileResult[], items: readonly SearchMatch[]): FileResult[] {
  const out = files.slice();
  for (const m of items) {
    const last = out[out.length - 1];
    if (last && last.path === m.path) out[out.length - 1] = { ...last, matches: [...last.matches, m] };
    else out.push({ path: m.path, relPath: m.relPath, matches: [m] });
  }
  return out;
}

export async function runSearch(): Promise<void> {
  clearTimeout(pending);
  pending = undefined;
  const { options } = useSearchStore.getState();
  const gen = ++generation;
  if (!options.query) {
    void searchService.cancel().catch(() => undefined);
    useSearchStore.setState({ running: false, files: [], total: 0, filesSearched: 0, truncated: false, error: null, searched: null });
    return;
  }
  useSearchStore.setState({
    running: true,
    files: [],
    total: 0,
    filesSearched: 0,
    truncated: false,
    error: null,
    collapsed: {},
    searched: options.query,
  });
  try {
    await searchService.searchText({ ...options }, (event) => {
      if (gen !== generation) return; // a newer search replaced this one
      if (event.type === 'matches') {
        useSearchStore.setState((s) => ({ files: mergeMatches(s.files, event.items), total: s.total + event.items.length }));
      } else {
        useSearchStore.setState({ running: false, filesSearched: event.filesSearched, truncated: event.truncated, error: event.error });
      }
    });
  } catch (e) {
    if (gen === generation) {
      useSearchStore.setState({ running: false });
      notifyError('Search failed', e);
    }
  }
}

export function cancelSearch(): void {
  clearTimeout(pending);
  pending = undefined;
  generation++;
  useSearchStore.setState({ running: false });
  void searchService.cancel().catch(() => undefined);
}

export function clearSearch(): void {
  cancelSearch();
  useSearchStore.setState({ files: [], total: 0, filesSearched: 0, truncated: false, error: null, searched: null });
}

import { create } from 'zustand';
import { searchService } from '../../services/search';
import { notify, notifyError } from '../../stores/notify';
import { askChoice } from '../../stores/dialog';
import { fsService } from '../../services/fs';
import { useEditorStore } from '../editor/editorStore';
import { replaceInText, searchRegExp } from './replaceAll';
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
  /** The Replace field is shown (VS Code: the chevron left of the search box). */
  replaceOpen: boolean;
  replace: string;
  /** A Replace All is writing files. */
  replacing: boolean;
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
  replaceOpen: false,
  replace: '',
  replacing: false,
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

export function toggleReplace(): void {
  useSearchStore.setState((s) => ({ replaceOpen: !s.replaceOpen }));
}

export function setReplaceText(replace: string): void {
  useSearchStore.setState({ replace });
}

/**
 * VS Code's Replace All: replaces every match in every file of the results, after asking. Files
 * are rewritten on disk (open editors reload them); a file with unsaved edits in an editor is
 * skipped, so no work is lost. Runs the search again afterwards.
 */
export async function replaceAllMatches(): Promise<void> {
  const st = useSearchStore.getState();
  if (st.running || st.replacing || st.files.length === 0 || st.searched !== st.options.query) return;
  const re = searchRegExp(st.options);
  if (!re) return;
  const { files, total, replace, options } = st;
  const what = `${total} ${total === 1 ? 'occurrence' : 'occurrences'} across ${files.length} ${files.length === 1 ? 'file' : 'files'}`;
  const choice = await askChoice({
    title: replace ? `Replace ${what} with “${replace}”?` : `Replace ${what} with nothing?`,
    message: 'Files are changed on disk. Use Source Control or your editor’s undo history to go back.',
    choices: [
      { id: 'cancel', label: 'Cancel' },
      { id: 'replace', label: 'Replace All', primary: true },
    ],
  });
  if (choice !== 'replace') return;
  useSearchStore.setState({ replacing: true });
  let replaced = 0;
  let changedFiles = 0;
  const skipped: string[] = [];
  const failed: string[] = [];
  const meta = useEditorStore.getState().meta;
  try {
    for (const f of files) {
      if (meta[f.path]?.dirty) {
        skipped.push(f.relPath);
        continue;
      }
      try {
        const file = await fsService.read(f.path);
        const before = file.content.replace(/\r\n/g, '\n');
        re.lastIndex = 0;
        const { text, count } = replaceInText(before, re, replace, options.regex);
        if (count === 0 || text === before) continue;
        await fsService.write({ path: f.path, content: text, lineEnding: file.lineEnding, bom: file.bom, expectedMtimeMs: file.mtimeMs });
        replaced += count;
        changedFiles++;
      } catch {
        failed.push(f.relPath);
      }
    }
  } finally {
    useSearchStore.setState({ replacing: false });
  }
  const parts = [`Replaced ${replaced} ${replaced === 1 ? 'occurrence' : 'occurrences'} in ${changedFiles} ${changedFiles === 1 ? 'file' : 'files'}`];
  if (skipped.length > 0) parts.push(`skipped ${skipped.length} with unsaved changes (${skipped.slice(0, 3).join(', ')}${skipped.length > 3 ? '…' : ''})`);
  if (failed.length > 0) parts.push(`could not change ${failed.slice(0, 3).join(', ')}${failed.length > 3 ? '…' : ''}`);
  notify(parts.join('; '), failed.length > 0 ? 'error' : undefined);
  await runSearch();
}

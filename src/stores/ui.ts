import { create } from 'zustand';
import { kv } from '../services/kv';

export type SidebarView = 'explorer' | 'search' | 'git';
export type BottomView = 'terminal' | 'problems' | 'references' | 'tasks' | 'tests' | 'debug' | 'todos' | 'runtimes' | 'database' | 'tools' | 'resources';

interface UiState {
  sidebar: SidebarView;
  bottom: BottomView;
  quickOpen: boolean;
  languagePicker: boolean;
  /** The list over the window: commands (⇧⌘P) or the file's symbols (⇧⌘O). */
  picker: 'commands' | 'symbols' | null;
  /** The settings window is open. */
  settings: boolean;
  settingsPage: 'general' | 'shortcuts';
  /** Bumped to ask the search input to take focus. */
  searchFocusToken: number;
  /** API testing tool turned on (saved); off means none of its code is loaded. */
  apiEnabled: boolean;
  /** The API testing view is shown (only while enabled). */
  apiOpen: boolean;
  /** POSTMAN has a tab, first in the editor's tab line, while it is open or behind a file. */
  apiTab: boolean;
}

export const useUiStore = create<UiState>()(() => ({
  sidebar: 'explorer',
  bottom: 'terminal',
  quickOpen: false,
  languagePicker: false,
  picker: null,
  settings: false,
  settingsPage: 'general',
  searchFocusToken: 0,
  apiEnabled: false,
  apiOpen: false,
  apiTab: false,
}));

export const setSidebar = (sidebar: SidebarView): void => useUiStore.setState({ sidebar });
export const setBottomView = (bottom: BottomView): void => useUiStore.setState({ bottom });
export const setLanguagePicker = (languagePicker: boolean): void => useUiStore.setState({ languagePicker });
export const setPicker = (picker: UiState['picker']): void => useUiStore.setState({ picker });
export const setQuickOpen = (quickOpen: boolean): void => useUiStore.setState({ quickOpen });
export const focusSearch = (): void =>
  useUiStore.setState((s) => ({ sidebar: 'search', searchFocusToken: s.searchFocusToken + 1 }));

const API_KEY = 'settings.apiTool';

/** Turns the API testing tool on (and opens it) or off (closes it and frees it). */
export function setApiEnabled(on: boolean): void {
  useUiStore.setState({ apiEnabled: on, apiOpen: on, apiTab: on });
  void kv.set(API_KEY, { enabled: on }).catch(() => undefined);
}

/** Shows POSTMAN (its tab comes first in the tab line) or puts it behind the files (its tab stays). */
export const setApiOpen = (open: boolean): void =>
  useUiStore.setState((s) => ({ apiOpen: s.apiEnabled && open, apiTab: s.apiEnabled && (open || s.apiTab) }));

/** Closes POSTMAN's tab (POSTMAN stays on; its requests are kept). */
export const closeApiTab = (): void => useUiStore.setState({ apiOpen: false, apiTab: false });

/** Reads whether the tool is on. The view itself stays closed until asked for. */
export async function loadApiToggle(): Promise<void> {
  const saved = (await kv.get(API_KEY).catch(() => undefined)) as { enabled?: unknown } | undefined;
  if (saved?.enabled === true) useUiStore.setState({ apiEnabled: true });
}

import { create } from 'zustand';
import { kv } from '../services/kv';

export type SidebarView = 'explorer' | 'search' | 'git';
export type BottomView = 'terminal' | 'problems' | 'references' | 'tasks' | 'runtimes' | 'database' | 'resources';

interface UiState {
  sidebar: SidebarView;
  bottom: BottomView;
  quickOpen: boolean;
  languagePicker: boolean;
  /** Bumped to ask the search input to take focus. */
  searchFocusToken: number;
  /** API testing tool turned on (saved); off means none of its code is loaded. */
  apiEnabled: boolean;
  /** The API testing view is shown (only while enabled). */
  apiOpen: boolean;
}

export const useUiStore = create<UiState>()(() => ({
  sidebar: 'explorer',
  bottom: 'terminal',
  quickOpen: false,
  languagePicker: false,
  searchFocusToken: 0,
  apiEnabled: false,
  apiOpen: false,
}));

export const setSidebar = (sidebar: SidebarView): void => useUiStore.setState({ sidebar });
export const setBottomView = (bottom: BottomView): void => useUiStore.setState({ bottom });
export const setLanguagePicker = (languagePicker: boolean): void => useUiStore.setState({ languagePicker });
export const setQuickOpen = (quickOpen: boolean): void => useUiStore.setState({ quickOpen });
export const focusSearch = (): void =>
  useUiStore.setState((s) => ({ sidebar: 'search', searchFocusToken: s.searchFocusToken + 1 }));

const API_KEY = 'settings.apiTool';

/** Turns the API testing tool on (and opens it) or off (closes it and frees it). */
export function setApiEnabled(on: boolean): void {
  useUiStore.setState({ apiEnabled: on, apiOpen: on });
  void kv.set(API_KEY, { enabled: on }).catch(() => undefined);
}

export const setApiOpen = (open: boolean): void =>
  useUiStore.setState((s) => ({ apiOpen: s.apiEnabled && open }));

/** Reads whether the tool is on. The view itself stays closed until asked for. */
export async function loadApiToggle(): Promise<void> {
  const saved = (await kv.get(API_KEY).catch(() => undefined)) as { enabled?: unknown } | undefined;
  if (saved?.enabled === true) useUiStore.setState({ apiEnabled: true });
}

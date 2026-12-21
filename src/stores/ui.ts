import { create } from 'zustand';

export type SidebarView = 'explorer' | 'search' | 'git';
export type BottomView = 'terminal' | 'problems' | 'references' | 'tasks' | 'runtimes' | 'database' | 'resources';

interface UiState {
  sidebar: SidebarView;
  bottom: BottomView;
  quickOpen: boolean;
  languagePicker: boolean;
  /** Bumped to ask the search input to take focus. */
  searchFocusToken: number;
}

export const useUiStore = create<UiState>()(() => ({
  sidebar: 'explorer',
  bottom: 'terminal',
  quickOpen: false,
  languagePicker: false,
  searchFocusToken: 0,
}));

export const setSidebar = (sidebar: SidebarView): void => useUiStore.setState({ sidebar });
export const setBottomView = (bottom: BottomView): void => useUiStore.setState({ bottom });
export const setLanguagePicker = (languagePicker: boolean): void => useUiStore.setState({ languagePicker });
export const setQuickOpen = (quickOpen: boolean): void => useUiStore.setState({ quickOpen });
export const focusSearch = (): void =>
  useUiStore.setState((s) => ({ sidebar: 'search', searchFocusToken: s.searchFocusToken + 1 }));

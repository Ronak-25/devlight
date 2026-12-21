import { create } from 'zustand';

export interface TerminalTab {
  id: number;
  title: string;
  /** Set when the shell has exited; the tab stays open so its output can be read. */
  exitCode?: number | null;
}

interface TerminalState {
  tabs: TerminalTab[];
  active: number | null;
}

export const useTerminalStore = create<TerminalState>()(() => ({ tabs: [], active: null }));

export function addTab(tab: TerminalTab): void {
  useTerminalStore.setState((s) => ({ tabs: [...s.tabs, tab], active: tab.id }));
}

export function removeTab(id: number): void {
  useTerminalStore.setState((s) => {
    const index = s.tabs.findIndex((t) => t.id === id);
    if (index === -1) return s;
    const tabs = s.tabs.filter((t) => t.id !== id);
    const active = s.active === id ? (tabs[Math.min(index, tabs.length - 1)]?.id ?? null) : s.active;
    return { tabs, active };
  });
}

export function markExited(id: number, code: number | null): void {
  useTerminalStore.setState((s) => ({
    tabs: s.tabs.map((t) => (t.id === id ? { ...t, exitCode: code } : t)),
  }));
}

export function setActiveTerminal(id: number): void {
  useTerminalStore.setState({ active: id });
}

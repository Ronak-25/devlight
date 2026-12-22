import { create } from 'zustand';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { runningInTauri } from '../services/ipc';
import { workspaceService } from '../services/workspace';
import type { ProjectTab, ProjectTabs } from '../types/ipc';
import { notifyError } from './notify';

/**
 * The project tabs of this window (Chrome-like). The backend owns the list: every tab is a
 * page of its own, and each page shows the same strip. This store mirrors it for this page.
 */
interface ProjectTabsState {
  tabs: ProjectTab[];
  /** This page's own label: the tab that is this page. */
  me: string;
}

export const useProjectTabs = create<ProjectTabsState>()(() => ({ tabs: [], me: '' }));

const apply = (t: ProjectTabs): void => useProjectTabs.setState({ tabs: t.tabs, me: t.me });

let started = false;

/** Loads the tabs and follows changes. Called once per page. */
export function startProjectTabs(): () => void {
  if (started) return () => undefined;
  started = true;
  void workspaceService.tabs().then(apply, () => undefined);
  if (!runningInTauri()) return () => undefined;
  // For this page only (a listener without a target would also hear the other tabs' events).
  const un = getCurrentWebviewWindow().listen<ProjectTabs>('project-tabs-changed', (e) => apply(e.payload));
  return () => {
    started = false;
    void un.then((fn) => fn());
  };
}

/** Re-reads the list (after opening or closing a folder in this page). */
export function refreshProjectTabs(): void {
  void workspaceService.tabs().then(apply, () => undefined);
}

export function switchProjectTab(label: string): void {
  const { tabs } = useProjectTabs.getState();
  if (tabs.find((t) => t.label === label)?.active) return;
  // Feels instant: the strip updates at once; the backend shows the page.
  useProjectTabs.setState({ tabs: tabs.map((t) => ({ ...t, active: t.label === label })) });
  void workspaceService.switchTab(label).catch((e) => {
    notifyError('Could not switch project', e);
    refreshProjectTabs();
  });
}

/** Next / previous project tab (wraps). */
export function cycleProjectTab(dir: 1 | -1): void {
  const { tabs } = useProjectTabs.getState();
  if (tabs.length < 2) return;
  const i = tabs.findIndex((t) => t.active);
  const next = tabs[(i + dir + tabs.length) % tabs.length];
  if (next) switchProjectTab(next.label);
}

/** ⌘1…⌘9 style: the n-th tab (9 = last). */
export function projectTabAt(n: number): void {
  const { tabs } = useProjectTabs.getState();
  const t = n >= 9 ? tabs[tabs.length - 1] : tabs[n - 1];
  if (t) switchProjectTab(t.label);
}

/** The ×: the tab's own page asks about unsaved work, then closes its folder. */
export function closeProjectTab(label: string): void {
  void workspaceService.closeTab(label).catch((e) => notifyError('Could not close the project', e));
}

export function closeActiveProjectTab(): void {
  const t = useProjectTabs.getState().tabs.find((x) => x.active);
  if (t) closeProjectTab(t.label);
}

export function moveProjectTab(label: string, to: number): void {
  const { tabs } = useProjectTabs.getState();
  const from = tabs.findIndex((t) => t.label === label);
  if (from < 0 || from === to) return;
  const next = [...tabs];
  const [tab] = next.splice(from, 1);
  if (!tab) return;
  next.splice(Math.min(to, next.length), 0, tab);
  useProjectTabs.setState({ tabs: next });
  void workspaceService.moveTab(label, to).catch(() => refreshProjectTabs());
}

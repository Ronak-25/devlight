import { useSettingsStore } from '../modules/settings/settingsStore';
import { create } from 'zustand';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { runningInTauri } from '../services/ipc';
import { workspaceService } from '../services/workspace';
import { claudeTabService } from '../services/claudeTab';
import type { ClaudeDownload, ClaudeInsets, ClaudeTabState, ProjectTab, ProjectTabs } from '../types/ipc';
import { notify, notifyError } from './notify';

/**
 * The project tabs of this window (Chrome-like). The backend owns the list: every tab is a
 * page of its own, and each page shows the same strip. This store mirrors it for this page.
 * The Claude tab (claude.ai in a webview of its own) sits pinned before them.
 */
interface ProjectTabsState {
  tabs: ProjectTab[];
  /** This page's own label: the tab that is this page. */
  me: string;
  claude: ClaudeTabState;
}

const CLAUDE_CLOSED: ClaudeTabState = { open: false, active: false, error: null };

export const useProjectTabs = create<ProjectTabsState>()(() => ({ tabs: [], me: '', claude: CLAUDE_CLOSED }));

const apply = (t: ProjectTabs): void => useProjectTabs.setState({ tabs: t.tabs, me: t.me, claude: t.claude ?? CLAUDE_CLOSED });

let started = false;

/** Loads the tabs and follows changes. Called once per page. */
export function startProjectTabs(): () => void {
  if (started) return () => undefined;
  started = true;
  void workspaceService.tabs().then(apply, () => undefined);
  if (!runningInTauri()) return () => undefined;
  // For this page only (a listener without a target would also hear the other tabs' events).
  const page = getCurrentWebviewWindow();
  const un = page.listen<ProjectTabs>('project-tabs-changed', (e) => apply(e.payload));
  const unDownload = page.listen<ClaudeDownload>('claude-download', (e) => {
    const { name, ok } = e.payload;
    if (ok) notify(`Downloaded ${name} to your Downloads folder`);
    else notify(`Could not download ${name}`, 'error');
  });
  return () => {
    started = false;
    void un.then((fn) => fn());
    void unDownload.then((fn) => fn());
  };
}

/** Re-reads the list (after opening or closing a folder in this page). */
export function refreshProjectTabs(): void {
  void workspaceService.tabs().then(apply, () => undefined);
}

export function switchProjectTab(label: string): void {
  const { tabs, claude } = useProjectTabs.getState();
  // The project behind the Claude tab is still the active one: clicking it brings it forward.
  if (tabs.find((t) => t.label === label)?.active && !claude.active) return;
  // Feels instant: the strip updates at once; the backend shows the page.
  useProjectTabs.setState({ tabs: tabs.map((t) => ({ ...t, active: t.label === label })), claude: { ...claude, active: false } });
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
  const { tabs, claude } = useProjectTabs.getState();
  if (claude.active) {
    closeClaudeTab();
    return;
  }
  const t = tabs.find((x) => x.active);
  if (t) closeProjectTab(t.label);
}

/** Where the Claude tab goes: under the top bar, above the status bar, full width. */
export function claudeInsets(): ClaudeInsets {
  const top = document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 40;
  const status = document.querySelector('.statusbar')?.getBoundingClientRect();
  const bottom = status ? Math.max(0, window.innerHeight - status.top) : 0;
  // The window counts in its own points, the page in zoomed ones.
  const zoom = useSettingsStore.getState().zoom / 100;
  return { top: Math.round(top * zoom), right: 0, bottom: Math.round(bottom * zoom), left: 0 };
}

/** Opens the Claude tab (claude.ai), creating it the first time, and brings it to the front. */
export function openClaudeTab(): void {
  const { claude } = useProjectTabs.getState();
  useProjectTabs.setState({ claude: { ...claude, open: true, active: true } });
  void claudeTabService.open(claudeInsets()).then(refreshProjectTabs, (e) => {
    notifyError('Could not open Claude', e);
    refreshProjectTabs();
  });
}

/** Closes the Claude tab: its page and memory go; the sign-in stays for next time. */
export function closeClaudeTab(): void {
  useProjectTabs.setState({ claude: CLAUDE_CLOSED });
  void claudeTabService.close().then(refreshProjectTabs, (e) => {
    notifyError('Could not close Claude', e);
    refreshProjectTabs();
  });
}

/** The Welcome tab while Claude is in front: Claude steps back, staying loaded. */
export function hideClaudeTab(): void {
  const { claude } = useProjectTabs.getState();
  if (!claude.active) return;
  useProjectTabs.setState({ claude: { ...claude, active: false } });
  void claudeTabService.hide().then(refreshProjectTabs, (e) => notifyError('Could not switch tabs', e));
}

/** Retry / Reload of the Claude tab. */
export function reloadClaudeTab(): void {
  const { claude } = useProjectTabs.getState();
  useProjectTabs.setState({ claude: { ...claude, error: null } });
  void claudeTabService.reload().then(refreshProjectTabs, (e) => notifyError('Could not reload Claude', e));
}

export function openClaudeInBrowser(): void {
  void claudeTabService.openInBrowser().catch((e) => notifyError('Could not open the browser', e));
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

import { call, lastCall } from './ipc';
import type { ProjectTabs, RecentProject, Workspace } from '../types/ipc';

export const workspaceService = {
  /** With `newWindow`, the folder opens in a new window (or the window that has it comes forward). */
  pick: (newWindow = false): Promise<Workspace | null> => call('pick_workspace', { newWindow }),
  /** Opens the chosen folder as a project tab of this window (or brings its tab forward). */
  pickInTab: (): Promise<Workspace | null> => call('pick_workspace', { newTab: true }),
  openRecentInTab: (id: number): Promise<Workspace | null> => call('open_recent_project', { id, newTab: true }),
  cloneInTab: (url: string): Promise<Workspace | null> => call('clone_repository', { url, newTab: true }),
  tabs: (): Promise<ProjectTabs> => call('project_tabs'),
  pageReady: (): Promise<null> => call('project_page_ready'),
  switchTab: (label: string): Promise<null> => call('project_tab_switch', { label }),
  moveTab: (label: string, to: number): Promise<null> => call('project_tab_move', { label, to }),
  closeTab: (label: string): Promise<null> => call('project_tab_close', { label }),
  /** Closes this page and keeps its tab; false if it has to stay (it is in front again). Only with calls held. */
  sleep: (): Promise<boolean> => lastCall('project_page_sleep'),
  showSelf: (): Promise<null> => call('project_show_self'),
  closeCheckReply: (ok: boolean): Promise<null> => call('close_check_reply', { ok }),
  openInitial: (): Promise<Workspace | null> => call('open_initial_folder'),
  openRecent: (id: number, newWindow = false): Promise<Workspace | null> => call('open_recent_project', { id, newWindow }),
  newWindow: (): Promise<null> => call('new_window'),
  cloneRepository: (url: string, newWindow = false): Promise<Workspace | null> =>
    call('clone_repository', { url, newWindow }),
  close: (): Promise<null> => call('close_workspace'),
  listRecent: (): Promise<RecentProject[]> => call('list_recent_projects'),
  removeRecent: (id: number): Promise<null> => call('remove_recent_project', { id }),
};

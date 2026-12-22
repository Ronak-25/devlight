import { call } from './ipc';
import type { RecentProject, Workspace } from '../types/ipc';

export const workspaceService = {
  /** With `newWindow`, the folder opens in a new window (or the window that has it comes forward). */
  pick: (newWindow = false): Promise<Workspace | null> => call('pick_workspace', { newWindow }),
  openInitial: (): Promise<Workspace | null> => call('open_initial_folder'),
  openRecent: (id: number, newWindow = false): Promise<Workspace | null> => call('open_recent_project', { id, newWindow }),
  newWindow: (): Promise<null> => call('new_window'),
  cloneRepository: (url: string, newWindow = false): Promise<Workspace | null> =>
    call('clone_repository', { url, newWindow }),
  close: (): Promise<null> => call('close_workspace'),
  listRecent: (): Promise<RecentProject[]> => call('list_recent_projects'),
  removeRecent: (id: number): Promise<null> => call('remove_recent_project', { id }),
};

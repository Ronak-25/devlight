import { call } from './ipc';
import type { RecentProject, Workspace } from '../types/ipc';

export const workspaceService = {
  pick: (): Promise<Workspace | null> => call('pick_workspace'),
  openInitial: (): Promise<Workspace | null> => call('open_initial_folder'),
  openRecent: (id: number): Promise<Workspace> => call('open_recent_project', { id }),
  close: (): Promise<null> => call('close_workspace'),
  listRecent: (): Promise<RecentProject[]> => call('list_recent_projects'),
  removeRecent: (id: number): Promise<null> => call('remove_recent_project', { id }),
};

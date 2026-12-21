import { confirmCloseTerminals } from '../modules/terminal/terminalActions';
import { create } from 'zustand';
import { workspaceService } from '../services/workspace';
import { notifyError } from './notify';
import { closeAllDocuments } from '../modules/editor/editorApi';
import type { RecentProject, Workspace } from '../types/ipc';

interface WorkspaceState {
  current: Workspace | null;
  recent: RecentProject[];
  busy: boolean;
  loadRecent: () => Promise<void>;
  openInitial: () => Promise<void>;
  pick: () => Promise<void>;
  openRecent: (id: number) => Promise<void>;
  removeRecent: (id: number) => Promise<void>;
  close: () => Promise<void>;
}

export const useWorkspaceStore = create<WorkspaceState>()((set, get) => {
  async function run(label: string, task: () => Promise<void>): Promise<void> {
    if (get().busy) return;
    set({ busy: true });
    try {
      await task();
    } catch (error) {
      notifyError(label, error);
    } finally {
      set({ busy: false });
    }
  }

  /** Open documents belong to the current workspace: settle unsaved changes before switching. */
  async function leaveCurrent(): Promise<boolean> {
    if (!get().current) return true;
    return (await closeAllDocuments()) && (await confirmCloseTerminals('Close Folder'));
  }

  return {
    current: null,
    recent: [],
    busy: false,
    // Read-only and harmless to overlap with other actions, so it does not take the busy flag.
    loadRecent: async () => {
      try {
        set({ recent: await workspaceService.listRecent() });
      } catch (error) {
        notifyError('Could not load recent projects', error);
      }
    },
    openInitial: () =>
      run('Could not open folder', async () => {
        const ws = await workspaceService.openInitial();
        if (ws) set({ current: ws });
      }),
    // With a project open, another folder opens in its own window (like VS Code); this one stays.
    pick: () =>
      run('Could not open folder', async () => {
        if (get().current) {
          await workspaceService.pick(true);
          set({ recent: await workspaceService.listRecent() });
          return;
        }
        const ws = await workspaceService.pick();
        if (ws) set({ current: ws, recent: await workspaceService.listRecent() });
      }),
    openRecent: (id) =>
      run('Could not open project', async () => {
        if (get().current) {
          await workspaceService.openRecent(id, true);
          set({ recent: await workspaceService.listRecent() });
          return;
        }
        const ws = await workspaceService.openRecent(id);
        set({ current: ws, recent: await workspaceService.listRecent() });
      }),
    removeRecent: (id) =>
      run('Could not remove project', async () => {
        await workspaceService.removeRecent(id);
        set({ recent: get().recent.filter((p) => p.id !== id) });
      }),
    close: () =>
      run('Could not close folder', async () => {
        if (!(await leaveCurrent())) return;
        await workspaceService.close();
        set({ current: null });
      }),
  };
});

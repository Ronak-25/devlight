import { confirmCloseTerminals } from '../modules/terminal/terminalActions';
import { create } from 'zustand';
import { workspaceService } from '../services/workspace';
import { refreshProjectTabs } from './projectTabs';
import { notify, notifyError } from './notify';
import { askText } from './dialog';
import { closeAllDocuments } from '../modules/editor/editorApi';
import { flushEditorSession, holdEditorSession } from '../modules/editor/editorSession';
import type { RecentProject, Workspace } from '../types/ipc';

interface WorkspaceState {
  current: Workspace | null;
  recent: RecentProject[];
  busy: boolean;
  loadRecent: () => Promise<void>;
  openInitial: () => Promise<void>;
  pick: () => Promise<void>;
  openRecent: (id: number) => Promise<void>;
  /** Clone Git Repository…: asks for the URL, then the folder to clone into. */
  cloneRepository: () => Promise<void>;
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
    // Remember this project's open files first: closing empties the editor.
    flushEditorSession();
    holdEditorSession(true);
    const ok = (await closeAllDocuments()) && (await confirmCloseTerminals('Close Folder'));
    if (!ok) holdEditorSession(false);
    return ok;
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
    // With a project open, another folder opens as a new project tab; this one stays as it is.
    pick: () =>
      run('Could not open folder', async () => {
        if (get().current) {
          await workspaceService.pickInTab();
          refreshProjectTabs();
          set({ recent: await workspaceService.listRecent() });
          return;
        }
        const ws = await workspaceService.pick();
        if (ws) set({ current: ws, recent: await workspaceService.listRecent() });
      }),
    openRecent: (id) =>
      run('Could not open project', async () => {
        if (get().current) {
          await workspaceService.openRecentInTab(id);
          refreshProjectTabs();
          set({ recent: await workspaceService.listRecent() });
          return;
        }
        const ws = await workspaceService.openRecent(id);
        set({ current: ws, recent: await workspaceService.listRecent() });
      }),
    cloneRepository: async () => {
      const url = await askText({
        title: 'Clone Git Repository',
        message: 'Repository URL (HTTPS or SSH). Next, choose the folder to clone into.',
        initial: '',
        validate: (v) =>
          /^(https?:\/\/|ssh:\/\/|git:\/\/)\S+$|^[^\s@/:]+@[^\s/:]+:\S+$/i.test(v.trim())
            ? null
            : 'Enter a URL like https://github.com/owner/repo.git or git@github.com:owner/repo.git',
      });
      if (!url) return;
      await run('Could not clone the repository', async () => {
        notify('Cloning… this can take a while for large repositories.');
        // With a project open the clone opens as a new project tab; this one stays as it is.
        const inNewTab = get().current !== null;
        const ws = inNewTab ? await workspaceService.cloneInTab(url.trim()) : await workspaceService.cloneRepository(url.trim());
        if (ws) set({ current: ws });
        refreshProjectTabs();
        set({ recent: await workspaceService.listRecent() });
        notify(inNewTab ? 'Cloned. The repository opened in a new tab.' : 'Cloned and opened.', 'info');
      });
    },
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
        refreshProjectTabs();
      }),
  };
});

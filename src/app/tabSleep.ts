/**
 * A project tab left in the background goes to sleep: its page (most of a project's memory) is
 * closed, and opens again when the tab is clicked. The backend asks after some minutes; this
 * decides whether anything would be lost, and remembers how the page looks.
 */
import { holdCalls, releaseCalls } from '../services/ipc';
import { kv } from '../services/kv';
import { workspaceService } from '../services/workspace';
import { useDialogStore } from '../stores/dialog';
import { embeddedCount } from '../modules/terminal/terminalActions';
import { useDebugStore } from '../modules/debug/debugStore';
import { useTestStore } from '../modules/testing/testStore';
import { useLayoutStore, type PanelId, type RightView } from '../stores/layout';
import { useUiStore, type BottomView, type SidebarView } from '../stores/ui';
import { useWorkspaceStore } from '../stores/workspace';
import { useDbStore } from '../modules/database/dbStore';
import { dirtyPaths } from '../modules/editor/editorApi';
import { holdEditorSession } from '../modules/editor/editorSession';
import { useEditorStore } from '../modules/editor/editorStore';
import type { SavedEditor } from '../modules/editor/editorWake';
import { expandDir, selectPath, useExplorerStore } from '../modules/explorer/explorerStore';
import { useGitStore, type DiffTarget } from '../modules/git/gitStore';
import { usePreviewStore } from '../modules/markdown/previewActions';
import { useSearchStore } from '../modules/search/searchStore';
import { useTerminalStore } from '../modules/terminal/terminalStore';
import { isWithin } from '../utils/path';

interface SavedPage {
  version: 1;
  /** Ids can be used again once a project is removed from the list. */
  root: string;
  editor: SavedEditor;
  outline: boolean;
  explorer: { expanded: string[]; selected: string | null };
  layout: { visible: Record<PanelId, boolean>; size: Record<PanelId, number>; rightView: RightView };
  ui: { sidebar: SidebarView; bottom: BottomView; apiOpen: boolean; apiTab: boolean };
  git: { diff: DiffTarget | null; diffShown: boolean; graph: boolean; history?: { repo: string; path: string; saves?: boolean } | null };
}

/** By the project's id: the store takes no paths in its keys. */
const key = (id: number): string => `session.asleep.${id}`;

/** Why this page must stay loaded, or null. Whatever is not saved anywhere counts. */
export async function keepsAwake(): Promise<string | null> {
  const ws = useWorkspaceStore.getState();
  if (!ws.current || ws.busy) return 'opening or closing';
  if (dirtyPaths().length > 0) return 'unsaved files';
  if (Object.values(useEditorStore.getState().meta).some((m) => m.dirty || m.conflict !== 'none')) return 'a file to settle';
  if (useTerminalStore.getState().tabs.length > 0) return 'terminals';
  if (embeddedCount() > 0) return 'Claude Code';
  if (useTestStore.getState().running) return 'tests';
  if (useDebugStore.getState().status !== 'idle') return 'the debugger';
  if (useDialogStore.getState().current) return 'a question';
  const git = useGitStore.getState();
  if (git.busy || git.amend || git.message.trim() || Object.keys(git.drafts).length > 0) return 'a commit being written';
  const search = useSearchStore.getState();
  if (search.running || search.replacing || search.options.query) return 'a search';
  const db = useDbStore.getState();
  if (db.connected.length > 0 || db.draft || Object.keys(db.running).length > 0 || Object.values(db.queries).some((q) => q.trim())) {
    return 'a database';
  }
  // Its answers stop with the page; what is being typed is saved nowhere.
  const { useAiStore } = await import('../modules/ai/aiStore');
  const ai = useAiStore.getState();
  if (ai.running || ai.draft.trim() || ai.extra.length > 0) return 'a Claude chat';
  if (document.querySelector('.cm-ai-prompt')) return 'an inline edit';
  if (useUiStore.getState().apiEnabled) {
    // Requests are saved as they are edited; what came back is not.
    const { useApiStore } = await import('../modules/api/apiStore');
    if (useApiStore.getState().tabs.some((t) => t.loading || t.response || t.error)) return 'an API response';
  }
  return null;
}

async function save(root: string): Promise<SavedPage> {
  const { saveEditor } = await import('../modules/editor/editorWake');
  const { visible, size, rightView } = useLayoutStore.getState();
  const { sidebar, bottom, apiOpen, apiTab } = useUiStore.getState();
  const { diff, diffShown, graph, history } = useGitStore.getState();
  const { expanded, selected } = useExplorerStore.getState();
  return {
    version: 1,
    root,
    editor: saveEditor(),
    outline: usePreviewStore.getState().outline,
    explorer: { expanded: Object.keys(expanded).filter((p) => expanded[p]), selected },
    layout: { visible, size, rightView },
    ui: { sidebar, bottom, apiOpen, apiTab },
    git: { diff, diffShown, graph, history },
  };
}

/** The backend asks (`sleep-check`): closes this page if nothing would be lost. */
export async function sleepIfIdle(): Promise<void> {
  const project = useWorkspaceStore.getState().current;
  if (!project || (await keepsAwake())) return;
  const { id, root } = project;
  await kv.set(key(id), await save(root));
  // Saving took a moment; nothing may have started meanwhile, or still be waiting for an answer.
  holdEditorSession(true);
  if ((await holdCalls()) && !(await keepsAwake()) && (await workspaceService.sleep().catch(() => false))) return;
  releaseCalls();
  holdEditorSession(false);
  await kv.set(key(id), null).catch(() => undefined);
}

/** Puts a project back as it was when its tab went to sleep. False: it was not asleep. */
export async function wake(root: string): Promise<boolean> {
  const project = useWorkspaceStore.getState().current;
  if (project?.root !== root) return false;
  const s = (await kv.get(key(project.id)).catch(() => undefined)) as SavedPage | null | undefined;
  if (s?.version !== 1 || s.root !== root) return false;
  // Once only: closed normally from here on, the project opens the usual way.
  await kv.set(key(project.id), null).catch(() => undefined);
  const current = (): boolean => useWorkspaceStore.getState().current?.root === root;
  if (!current()) return true;
  useLayoutStore.setState(s.layout);
  useUiStore.setState({ sidebar: s.ui.sidebar, bottom: s.ui.bottom });
  usePreviewStore.setState({ outline: s.outline });
  // Parents first: a folder shows only inside an open one.
  for (const dir of [...s.explorer.expanded].sort((a, b) => a.length - b.length)) {
    if (isWithin(dir, root)) void expandDir(dir);
  }
  selectPath(s.explorer.selected);
  const { restoreEditor } = await import('../modules/editor/editorWake');
  await restoreEditor(s.editor, current);
  if (!current()) return true;
  // Last: opening a file brings the editor in front of these.
  useGitStore.setState(s.git);
  useUiStore.setState({ apiOpen: s.ui.apiOpen, apiTab: s.ui.apiTab });
  return true;
}

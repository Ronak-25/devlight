import { useEffect } from 'react';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { runningInTauri } from '../services/ipc';
import { workspaceService } from '../services/workspace';
import { flushEditorSession, holdEditorSession, startEditorSession } from '../modules/editor/editorSession';
import type { CloseCheckPayload, FsChangedPayload, LspExitPayload, TerminalExitPayload } from '../types/ipc';
import { initLsp, loadLsp } from '../modules/lsp/lspEntry';
import { initGit, onFilesChanged } from '../modules/git/gitActions';
import {
  applyTerminalFontSize,
  applyTerminalTheme,
  busyTerminalCount,
  confirmCloseTerminals,
  handleTerminalExit,
} from '../modules/terminal/terminalActions';
import { refreshForChanges } from '../modules/explorer/explorerStore';
import {
  applyWordWrap,
  closeAllDocuments,
  dirtyPaths,
  handleFsChanged,
  remeasureEditors,
  saveAll,
} from '../modules/editor/editorApi';
import { loadSettings, useSettingsStore } from '../modules/settings/settingsStore';
import { useWorkspaceStore } from '../stores/workspace';
import { loadApiToggle } from '../stores/ui';

/** Backend events, window lifecycle and settings side effects. Registered once. */
export function useAppEvents(): void {
  useEffect(() => {
    void loadSettings();
    void loadApiToggle();
    initLsp();
    const stopGit = initGit();
    const unsubSettings = useSettingsStore.subscribe((s, prev) => {
      if (s.wordWrap !== prev.wordWrap) applyWordWrap(s.wordWrap);
      if (s.fontSize !== prev.fontSize) {
        remeasureEditors();
        applyTerminalFontSize(s.fontSize);
      }
      // After the new data-theme is applied, so the terminal reads the new CSS colours.
      if (s.theme !== prev.theme) requestAnimationFrame(() => void applyTerminalTheme());
    });

    const onBlur = (): void => {
      if (useSettingsStore.getState().autoSave === 'onFocusChange') void saveAll();
    };
    window.addEventListener('blur', onBlur);

    const unlisteners: Array<Promise<() => void>> = [];
    if (runningInTauri()) {
      // Events for this page only: every project tab is a page with its own project (files,
      // terminals, Git), like a window of its own.
      const listen = getCurrentWebviewWindow().listen.bind(getCurrentWebviewWindow());
      unlisteners.push(Promise.resolve(startEditorSession()));
      void useWorkspaceStore.getState().openInitial();
      const filesChanged = (paths: readonly string[]): void => {
        void refreshForChanges(paths);
        handleFsChanged(paths);
        onFilesChanged();
      };
      unlisteners.push(
        listen<FsChangedPayload>('fs-changed', (e) => filesChanged(e.payload.paths)),
        // Back from the background (file watching was paused): rescan once.
        listen('project-resumed', () => {
          const root = useWorkspaceStore.getState().current?.root;
          if (root) filesChanged([root]);
        }),
        // In the background for some minutes: this page may close until its tab is clicked.
        listen('sleep-check', () => void import('./tabSleep').then((m) => m.sleepIfIdle())),
        // A spare page reused for a new project tab.
        listen('open-initial', () => void useWorkspaceStore.getState().openInitial()),
        listen<TerminalExitPayload>('terminal-exit', (e) => handleTerminalExit(e.payload.id, e.payload.code)),
        listen<LspExitPayload>('lsp-exit', (e) => void loadLsp().then((m) => m.handleLspExit(e.payload))),
        listen('menu-open-folder', () => void useWorkspaceStore.getState().pick()),
        // Closing this tab, its window, or quitting: settle unsaved files and running terminals.
        // A tab in the background comes to the front first when it needs to ask.
        listen<CloseCheckPayload>('close-check', (e) => void closeCheck(e.payload.reason)),
      );
      void workspaceService.pageReady().catch(() => undefined);
    }

    return () => {
      stopGit();
      unsubSettings();
      window.removeEventListener('blur', onBlur);
      for (const u of unlisteners) void u.then((fn) => fn());
    };
  }, []);
}

async function closeCheck(reason: CloseCheckPayload['reason']): Promise<void> {
  const needsUser = dirtyPaths().length > 0 || (await busyTerminalCount()) > 0;
  if (needsUser) await workspaceService.showSelf().catch(() => undefined);
  if (reason === 'tab') {
    const ws = useWorkspaceStore.getState();
    if (ws.current) await ws.close();
    else await workspaceService.close();
    return;
  }
  flushEditorSession();
  holdEditorSession(true);
  const ok = (await closeAllDocuments()) && (await confirmCloseTerminals(reason === 'quit' ? 'Quit' : 'Close Window'));
  if (!ok) holdEditorSession(false);
  await workspaceService.closeCheckReply(ok).catch(() => undefined);
}

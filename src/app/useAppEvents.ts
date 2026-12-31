import { useEffect } from 'react';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { runningInTauri } from '../services/ipc';
import { workspaceService } from '../services/workspace';
import { flushEditorSession, holdEditorSession, openGivenLater, startEditorSession } from '../modules/editor/editorSession';
import type { CloseCheckPayload, DebugEndPayload, FsChangedPayload, LspExitPayload, TerminalExitPayload, TerminalIdlePayload } from '../types/ipc';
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
  applySticky,
  applyWordWrap,
  closeAllDocuments,
  dirtyPaths,
  handleFsChanged,
  remeasureEditors,
  saveAll,
} from '../modules/editor/editorApi';
import { followAccount } from '../modules/git/account';
import { loadSettings, useSettingsStore, watchSettings } from '../modules/settings/settingsStore';
import { useWorkspaceStore } from '../stores/workspace';
import { startRecentFiles } from '../modules/editor/recentFiles';
import { openSettings } from '../modules/settings/openSettings';
import { loadApiToggle } from '../stores/ui';
import { lookAtPlace, lookForUpdate } from '../stores/update';
import { onTerminalIdle, watchTerminals } from '../stores/away';
import { changesMayDiffer } from '../modules/claudeCode/changes';

/** Backend events, window lifecycle and settings side effects. Registered once. */
export function useAppEvents(): void {
  useEffect(() => {
    // After the settings are read: the check can be turned off there.
    void loadSettings().then(lookForUpdate).then(lookAtPlace);
    // Back in DevLite: the backend asks GitHub again only when its last answer is hours old.
    const onFocus = (): void => void lookForUpdate();
    window.addEventListener('focus', onFocus);
    const stopSettings = watchSettings();
    const stopWatching = watchTerminals();
    const stopRecent = startRecentFiles();
    void loadApiToggle();
    initLsp();
    const stopGit = initGit();
    const stopAccount = followAccount();
    const unsubSettings = useSettingsStore.subscribe((s, prev) => {
      if (s.wordWrap !== prev.wordWrap) applyWordWrap(s.wordWrap);
      if (s.stickyScroll !== prev.stickyScroll) applySticky(s.stickyScroll);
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
        onFilesChanged(paths);
        changesMayDiffer();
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
        listen<TerminalIdlePayload>('terminal-idle', (e) => onTerminalIdle(e.payload)),
        listen<LspExitPayload>('lsp-exit', (e) => void loadLsp().then((m) => m.handleLspExit(e.payload))),
        listen<DebugEndPayload>('debug-end', (e) => void import('../modules/debug/debugActions').then((m) => m.handleDebugEnd(e.payload))),
        // Double-clicked in the Finder, or given to `devlite`, for this project.
        listen('open-files', () => void openGivenLater()),
        listen('menu-open-folder', () => void useWorkspaceStore.getState().pick()),
        listen('menu-settings', openSettings),
        // Closing this tab, its window, or quitting: settle unsaved files and running terminals.
        // A tab in the background comes to the front first when it needs to ask.
        listen<CloseCheckPayload>('close-check', (e) => void closeCheck(e.payload.reason)),
      );
      void workspaceService.pageReady().catch(() => undefined);
    }

    return () => {
      stopGit();
      stopAccount();
      stopSettings();
      stopRecent();
      stopWatching();
      unsubSettings();
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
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

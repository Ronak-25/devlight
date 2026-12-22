import { useEffect } from 'react';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { call, runningInTauri } from '../services/ipc';
import type { FsChangedPayload, LspExitPayload, TerminalExitPayload } from '../types/ipc';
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
      // Events for this window only: every window has its own project (files, terminals, Git).
      const listen = getCurrentWebviewWindow().listen.bind(getCurrentWebviewWindow());
      void useWorkspaceStore.getState().openInitial();
      unlisteners.push(
        listen<FsChangedPayload>('fs-changed', (e) => {
          void refreshForChanges(e.payload.paths);
          handleFsChanged(e.payload.paths);
          onFilesChanged();
        }),
        listen<TerminalExitPayload>('terminal-exit', (e) => handleTerminalExit(e.payload.id, e.payload.code)),
        listen<LspExitPayload>('lsp-exit', (e) => void loadLsp().then((m) => m.handleLspExit(e.payload))),
        listen('menu-open-folder', () => void useWorkspaceStore.getState().pick()),
        listen('menu-quit', () => {
          void (async () => {
            if ((await closeAllDocuments()) && (await confirmCloseTerminals('Quit'))) await call('quit_app');
          })();
        }),
        getCurrentWindow().onCloseRequested(async (event) => {
          if (dirtyPaths().length === 0 && (await busyTerminalCount()) === 0) return;
          event.preventDefault();
          if ((await closeAllDocuments()) && (await confirmCloseTerminals('Close Window'))) {
            await getCurrentWindow().destroy();
          }
        }),
      );
    }

    return () => {
      stopGit();
      unsubSettings();
      window.removeEventListener('blur', onBlur);
      for (const u of unlisteners) void u.then((fn) => fn());
    };
  }, []);
}

import { useEffect } from 'react';
import { contextMenuOpen, onContextMenuToggle } from '../components/ContextMenu';
import { claudeTabService } from '../services/claudeTab';
import { runningInTauri } from '../services/ipc';
import { useDialogStore } from '../stores/dialog';
import { useLayoutStore } from '../stores/layout';
import { hideClaudeTab, openClaudeInBrowser, reloadClaudeTab, useProjectTabs } from '../stores/projectTabs';
import { useUiStore } from '../stores/ui';

/**
 * The place of the Claude tab, under the top bar. The page itself (claude.ai) is a native view
 * the backend lays over this area; what shows here is only seen while it loads, while a menu
 * or dialog of DevLite is open over it, or when claude.ai cannot be reached (then with Retry).
 */
export function ClaudeStage() {
  const claude = useProjectTabs((s) => s.claude);
  const showing = claude.active && !claude.error;

  // DevLite's menus and dialogs are part of this page, and the native view is drawn above the
  // page: it steps aside while one is open.
  useEffect(() => {
    if (!showing || !runningInTauri()) return;
    let covered = false;
    const update = (): void => {
      const next = contextMenuOpen() || useDialogStore.getState().current !== null;
      if (next === covered) return;
      covered = next;
      void claudeTabService.cover(next).catch(() => undefined);
    };
    const offMenu = onContextMenuToggle(update);
    const offDialog = useDialogStore.subscribe(update);
    return () => {
      offMenu();
      offDialog();
      if (covered) void claudeTabService.cover(false).catch(() => undefined);
    };
  }, [showing]);

  // The top bar's Sidebar, Claude chat and POSTMAN buttons (and their menu items) change the
  // project behind this tab: the project comes forward, so the change is seen.
  useEffect(() => {
    if (!claude.active) return;
    const offLayout = useLayoutStore.subscribe((s, prev) => {
      if (s.visible !== prev.visible || s.rightView !== prev.rightView) hideClaudeTab();
    });
    const offUi = useUiStore.subscribe((s, prev) => {
      if (s.apiEnabled !== prev.apiEnabled) hideClaudeTab();
    });
    return () => {
      offLayout();
      offUi();
    };
  }, [claude.active]);

  if (!claude.active) return null;
  return (
    <section className="claude-stage" aria-label="Claude">
      {claude.error ? (
        <div className="claude-stage__card" role="alert">
          <span className="claude-stage__icon" aria-hidden="true" />
          <h2 className="claude-stage__title">Claude could not be loaded</h2>
          <p className="claude-stage__text">{claude.error}</p>
          <div className="claude-stage__actions">
            <button type="button" className="btn btn--primary" onClick={reloadClaudeTab}>
              Retry
            </button>
            <button type="button" className="btn" onClick={openClaudeInBrowser}>
              Open in Browser
            </button>
          </div>
        </div>
      ) : (
        <div className="claude-stage__placeholder" aria-live="polite">
          <span className="claude-stage__icon" aria-hidden="true" />
          <span>claude.ai</span>
        </div>
      )}
    </section>
  );
}

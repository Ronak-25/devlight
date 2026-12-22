import { closeActiveProjectTab, cycleProjectTab } from '../stores/projectTabs';
import { lazy, Suspense, useEffect, useMemo, useRef, type CSSProperties } from 'react';
import { TopBar } from './TopBar';
import { StatusBar } from './StatusBar';
import { useAppEvents } from './useAppEvents';
import { Panel } from '../components/Panel';
import { PanelPull } from '../components/PanelPull';
import { ResizeHandle } from '../components/ResizeHandle';
import { DialogHost } from '../components/DialogHost';
import { ContextMenuHost } from '../components/ContextMenu';
import { Welcome } from '../modules/workspace/Welcome';
import { Sidebar } from '../modules/workspace/Sidebar';
import { QuickOpen } from '../modules/search/QuickOpen';
import { LanguagePicker } from '../modules/languages/LanguagePicker';
import { BottomPanel } from '../modules/workspace/BottomPanel';
import { focusOrCreateTerminal, resetTerminals } from '../modules/terminal/terminalActions';
import { clearSearch } from '../modules/search/searchStore';
import { setExplorerRoot } from '../modules/explorer/explorerStore';
import {
  closeActiveTab,
  closeOtherTabs,
  cycleTab,
  focusPaneEditor,
  saveActive,
  saveAll,
  toggleSplit,
} from '../modules/editor/editorApi';
import { FONT_SIZE_RANGE, updateSettings, useSettingsStore } from '../modules/settings/settingsStore';
import { PANEL_LIMITS, useLayoutStore } from '../stores/layout';
import { useWorkspaceStore } from '../stores/workspace';
import { focusSearch, setQuickOpen, useUiStore } from '../stores/ui';
import { useGitStore } from '../modules/git/gitStore';
import { showSourceControl } from '../modules/git/gitActions';
import { useGlobalShortcuts, type ShortcutTable } from '../hooks/useGlobalShortcuts';
import { formatDocument } from '../modules/lsp/lspEntry';

// Separate chunk (with its CSS): loaded the first time the preview panel opens.
// The editor (CodeMirror) is its own chunk: the welcome screen never loads it.
const EditorArea = lazy(() => import('../modules/editor/EditorArea').then((m) => ({ default: m.EditorArea })));
const MarkdownPreview = lazy(() => import('../modules/markdown/MarkdownPreview'));
const DiffView = lazy(() => import('../modules/git/DiffView'));
// Git Graph: its own chunk, loaded the first time it is opened.
const GitGraph = lazy(() => import('../modules/git/GitGraph'));
// API testing tool: its code and CSS load only when the tool is turned on and opened.
const ApiClient = lazy(() => import('../modules/api/ApiClient'));
const BranchPicker = lazy(() => import('../modules/git/BranchPicker').then((m) => ({ default: m.BranchPicker })));

function whenWorkspace(run: () => void): () => void {
  return () => {
    if (useWorkspaceStore.getState().current) run();
  };
}

function bumpFontSize(delta: number): void {
  const next = useSettingsStore.getState().fontSize + delta;
  updateSettings({ fontSize: Math.min(FONT_SIZE_RANGE[1], Math.max(FONT_SIZE_RANGE[0], next)) });
}

export function App() {
  const shell = useRef<HTMLDivElement>(null);
  const visible = useLayoutStore((s) => s.visible);
  const size = useLayoutStore((s) => s.size);
  const setSize = useLayoutStore((s) => s.setSize);
  const workspace = useWorkspaceStore((s) => s.current);
  const quickOpen = useUiStore((s) => s.quickOpen);
  const languagePicker = useUiStore((s) => s.languagePicker);
  const diffOpen = useGitStore((s) => s.diff !== null);
  const graphOpen = useGitStore((s) => s.graph);
  const branchPicker = useGitStore((s) => s.branchPicker);
  const apiOpen = useUiStore((s) => s.apiEnabled && s.apiOpen);

  useAppEvents();

  useEffect(() => {
    setExplorerRoot(workspace?.root ?? null);
    clearSearch();
    resetTerminals();
    setQuickOpen(false);
  }, [workspace?.root]);

  const shortcuts = useMemo<ShortcutTable>(() => {
    const layout = useLayoutStore.getState();
    return [
      ['Mod+O', () => void useWorkspaceStore.getState().pick()],
      // macOS gets these from the File menu; elsewhere the shortcut opens the window.
      ['Mod+Shift+N', () => void import('../services/workspace').then((m) => m.workspaceService.newWindow())],
      ['Mod+B', () => layout.toggle('explorer')],
      ['Mod+J', () => layout.toggle('bottom')],
      ['Mod+Alt+B', () => layout.toggle('right')],
      ['Mod+S', () => void saveActive()],
      ['Mod+Alt+S', () => void saveAll()],
      ['Mod+W', () => void closeActiveTab()],
      ['Mod+Alt+T', () => void closeOtherTabs()],
      ['Mod+N', whenWorkspace(() => void import('../modules/explorer/fileActions').then((m) => m.newFileNearActive()))],
      ['Mod+P', whenWorkspace(() => setQuickOpen(true))],
      [
        'Mod+Shift+F',
        whenWorkspace(() => {
          if (!useLayoutStore.getState().visible.explorer) layout.toggle('explorer');
          focusSearch();
        }),
      ],
      ['Mod+\\', () => void toggleSplit()],
      ['Mod+1', () => focusPaneEditor(0)],
      ['Mod+2', () => focusPaneEditor(1)],
      // Project tabs (Chrome-like): next / previous, close.
      ['Mod+Alt+ArrowRight', () => cycleProjectTab(1)],
      ['Mod+Alt+ArrowLeft', () => cycleProjectTab(-1)],
      ['Mod+Shift+W', closeActiveProjectTab],
      ['Ctrl+Tab', () => cycleTab(1)],
      ['Ctrl+Shift+Tab', () => cycleTab(-1)],
      ['Mod+=', () => bumpFontSize(1)],
      ['Mod+-', () => bumpFontSize(-1)],
      ['Mod+Shift+V', () => void import('../modules/markdown/previewActions').then((m) => m.previewShortcut())],
      ['Ctrl+Shift+G', () => showSourceControl()],
      // Run the editor selection (or file) on the active database connection.
      ['Mod+Shift+Enter', () => void import('../modules/database/dbActions').then((m) => m.runEditorSelection())],
      ['Ctrl+`', whenWorkspace(() => void focusOrCreateTerminal())],
      ['Alt+z', () => updateSettings({ wordWrap: !useSettingsStore.getState().wordWrap })],
      // Format Document. With a language server attached, the editor's own key binding runs first.
      ['Shift+Alt+F', whenWorkspace(() => void formatDocument())],
    ];
  }, []);
  useGlobalShortcuts(shortcuts);

  const style = {
    '--explorer-w': `${visible.explorer ? size.explorer : 0}px`,
    '--bottom-h': `${visible.bottom ? size.bottom : 0}px`,
    '--right-w': `${visible.right ? size.right : 0}px`,
  } as CSSProperties;

  return (
    <div className="shell" ref={shell} style={style}>
      <TopBar />
      <div className="shell__main">
        {/* The icon bar always shows; the sidebar panel beside it opens and closes (VS Code). */}
        <div className="shell__explorer">
          <Sidebar root={workspace?.root ?? null} open={visible.explorer} />
        </div>
        {visible.explorer ? (
          <>
            <ResizeHandle
              target={shell}
              cssVar="--explorer-w"
              axis="x"
              start={size.explorer}
              min={PANEL_LIMITS.explorer[0]}
              max={PANEL_LIMITS.explorer[1]}
              onCommit={(px) => setSize('explorer', px)}
              label="Resize sidebar"
            />
          </>
        ) : null}

        <div className="shell__center">
          <main className={`shell__editor ${workspace ? 'shell__editor--tabs' : ''}`}>
            {workspace ? (
              <Suspense fallback={null}>
                <EditorArea />
              </Suspense>
            ) : (
              <Welcome />
            )}
            {apiOpen ? (
              <Suspense fallback={null}>
                <ApiClient />
              </Suspense>
            ) : null}
            {graphOpen && workspace ? (
              <Suspense fallback={null}>
                <GitGraph />
              </Suspense>
            ) : null}
            {diffOpen && workspace ? (
              <Suspense fallback={null}>
                <DiffView />
              </Suspense>
            ) : null}
          </main>
          <PanelPull target={shell} />
          {visible.bottom ? (
            <>
              <ResizeHandle
                target={shell}
                cssVar="--bottom-h"
                axis="y"
                invert
                start={size.bottom}
                min={PANEL_LIMITS.bottom[0]}
                max={PANEL_LIMITS.bottom[1]}
                onCommit={(px) => setSize('bottom', px)}
                label="Resize bottom panel"
              />
              <BottomPanel hasWorkspace={Boolean(workspace)} />
            </>
          ) : null}
        </div>

        {visible.right ? (
          <>
            <ResizeHandle
              target={shell}
              cssVar="--right-w"
              axis="x"
              invert
              start={size.right}
              min={PANEL_LIMITS.right[0]}
              max={PANEL_LIMITS.right[1]}
              onCommit={(px) => setSize('right', px)}
              label="Resize side panel"
            />
            <Panel title="Preview" className="shell__right">
              <Suspense fallback={null}>
                <MarkdownPreview />
              </Suspense>
            </Panel>
          </>
        ) : null}
      </div>
      <StatusBar />
      {quickOpen && workspace ? <QuickOpen /> : null}
      {languagePicker && workspace ? <LanguagePicker /> : null}
      {branchPicker && workspace ? (
        <Suspense fallback={null}>
          <BranchPicker />
        </Suspense>
      ) : null}
      <DialogHost />
      <ContextMenuHost />
    </div>
  );
}

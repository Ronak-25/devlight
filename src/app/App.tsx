import { startDebugging, stepDebugger, stopDebugging, toggleBreakpointHere } from '../modules/debug/debugKeys';
import { useDebugStore } from '../modules/debug/debugStore';
import { resetChanges } from '../modules/claudeCode/changes';
import { resetCode } from '../modules/claudeCode/codeStore';
import { goToNextBookmark, toggleBookmarkHere } from '../modules/todos/bookmarks';
import { resetTests } from '../modules/testing/testStore';
import { closeActiveProjectTab, cycleProjectTab } from '../stores/projectTabs';
import { lazy, Suspense, useEffect, useMemo, useRef, type CSSProperties } from 'react';
import { TopBar } from './TopBar';
import { StatusBar } from './StatusBar';
import { useAppEvents } from './useAppEvents';
import { PanelPull } from '../components/PanelPull';
import { ResizeHandle } from '../components/ResizeHandle';
import { DialogHost } from '../components/DialogHost';
import { Popups } from '../components/Popups';
import { UpdateCard } from '../components/UpdateCard';
import { ContextMenuHost } from '../components/ContextMenu';
import { Welcome } from '../modules/workspace/Welcome';
import { Sidebar } from '../modules/workspace/Sidebar';
import { QuickOpen } from '../modules/search/QuickOpen';
import { LanguagePicker } from '../modules/languages/LanguagePicker';
import { BottomPanel } from '../modules/workspace/BottomPanel';
import { focusOrCreateTerminal, resetTerminals, splitTerminal } from '../modules/terminal/terminalActions';
import { clearSearch } from '../modules/search/searchStore';
import { setExplorerRoot } from '../modules/explorer/explorerStore';
import {
  closeActiveTab,
  closeOtherTabs,
  goToPlace,
  reopenClosedTab,
  cycleTab,
  focusPaneEditor,
  saveActive,
  saveAll,
  toggleSplit,
} from '../modules/editor/editorApi';
import { openSettings } from '../modules/settings/openSettings';
import { stepZoom, updateSettings, useSettingsStore } from '../modules/settings/settingsStore';
import { PANEL_LIMITS, useLayoutStore } from '../stores/layout';
import { useWorkspaceStore } from '../stores/workspace';
import { focusSearch, setPicker, setQuickOpen, useUiStore } from '../stores/ui';
import { useAccount } from '../modules/git/account';
import { useGitStore } from '../modules/git/gitStore';
import { showSourceControl } from '../modules/git/gitActions';
import { useGlobalShortcuts, type ShortcutTable } from '../hooks/useGlobalShortcuts';
import { formatDocument } from '../modules/lsp/lspEntry';
import { RightPanel } from './RightPanel';
import { ClaudeStage } from './ClaudeStage';
import { openClaudeChat } from '../modules/ai/aiActions';

// The editor (CodeMirror) is its own chunk: the welcome screen never loads it. The right panel's
// views (Markdown preview, Claude) load in RightPanel the first time each opens.
const EditorArea = lazy(() => import('../modules/editor/EditorArea').then((m) => ({ default: m.EditorArea })));
const DiffView = lazy(() => import('../modules/git/DiffView'));
// Git Graph: its own chunk, loaded the first time it is opened.
const GitGraph = lazy(() => import('../modules/git/GitGraph'));
// API testing tool: its code and CSS load only when the tool is turned on and opened.
const ApiClient = lazy(() => import('../modules/api/ApiClient'));
const FileHistory = lazy(() => import('../modules/git/FileHistory'));
const PullRequests = lazy(() => import('../modules/git/PullRequests'));
const LocalHistory = lazy(() => import('../modules/git/LocalHistory'));
const AccountDialog = lazy(() => import('../modules/git/AccountDialog'));
const SettingsDialog = lazy(() => import('../modules/settings/SettingsDialog'));
const Pickers = lazy(() => import('../modules/palette/Pickers'));
const BranchPicker = lazy(() => import('../modules/git/BranchPicker').then((m) => ({ default: m.BranchPicker })));

function whenWorkspace(run: () => void): () => void {
  return () => {
    if (useWorkspaceStore.getState().current) run();
  };
}

const inTerminal = (): boolean => document.activeElement?.closest('.terminal-host') != null;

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
  const pullsOpen = useGitStore((s) => s.pulls);
  const branchPicker = useGitStore((s) => s.branchPicker);
  const history = useGitStore((s) => s.history);
  const accounts = useAccount((s) => s.open);
  const picker = useUiStore((s) => s.picker);
  const settings = useUiStore((s) => s.settings);
  const apiOpen = useUiStore((s) => s.apiEnabled && s.apiOpen);

  useAppEvents();

  useEffect(() => {
    setExplorerRoot(workspace?.root ?? null);
    clearSearch();
    resetTerminals();
    resetTests();
    resetCode();
    resetChanges();
    if (useDebugStore.getState().status !== 'idle' || useDebugStore.getState().configs.length > 0) void import('../modules/debug/debugActions').then((m) => m.resetDebug());
    setQuickOpen(false);
    setPicker(null);
  }, [workspace?.root]);

  const shortcuts = useMemo<ShortcutTable>(() => {
    const layout = useLayoutStore.getState();
    return [
      ['Mod+O', () => void useWorkspaceStore.getState().pick()],
      // macOS gets these from the File menu; elsewhere the shortcut opens the window.
      ['Mod+Shift+N', () => void import('../services/workspace').then((m) => m.workspaceService.newWindow())],
      ['Mod+B', () => layout.toggle('explorer')],
      ['Mod+J', () => layout.toggle('bottom')],
      ['Mod+Alt+B', () => layout.toggleRight('preview')],
      // Claude: open the chat (with the cursor in it).
      ['Mod+L', openClaudeChat],
      ['Mod+S', () => void saveActive()],
      ['Mod+Alt+S', () => void saveAll({ format: true })],
      ['Mod+W', () => void closeActiveTab()],
      ['Mod+Alt+T', () => void closeOtherTabs()],
      ['Mod+Shift+T', () => void reopenClosedTab()],
      ['Ctrl+-', () => void goToPlace(-1)],
      ['Ctrl+Shift+_', () => void goToPlace(1)],
      // On a Mac the menu has this one.
      ['Mod+,', openSettings],
      ['Mod+N', whenWorkspace(() => void import('../modules/explorer/fileActions').then((m) => m.newFileNearActive()))],
      ['Mod+P', whenWorkspace(() => setQuickOpen(true))],
      ['Mod+Shift+P', () => setPicker('commands')],
      ['Mod+Shift+O', whenWorkspace(() => setPicker('symbols'))],
      [
        'Mod+Shift+F',
        whenWorkspace(() => {
          if (!useLayoutStore.getState().visible.explorer) layout.toggle('explorer');
          focusSearch();
        }),
      ],
      // In a terminal it splits the terminal, as in VS Code.
      ['Mod+\\', () => void (inTerminal() ? splitTerminal() : toggleSplit())],
      ['Mod+1', () => focusPaneEditor(0)],
      ['Mod+2', () => focusPaneEditor(1)],
      // Project tabs (Chrome-like): next / previous, close.
      ['Mod+Alt+ArrowRight', () => cycleProjectTab(1)],
      ['Mod+Alt+ArrowLeft', () => cycleProjectTab(-1)],
      ['Mod+Shift+W', closeActiveProjectTab],
      ['Ctrl+Tab', () => cycleTab(1)],
      ['Ctrl+Shift+Tab', () => cycleTab(-1)],
      ['Mod+=', () => stepZoom(1)],
      ['Mod+-', () => stepZoom(-1)],
      ['Mod+0', () => stepZoom(0)],
      ['Mod+Shift+V', () => void import('../modules/markdown/previewActions').then((m) => m.previewShortcut())],
      ['Ctrl+Shift+G', () => showSourceControl()],
      // Run the editor selection (or file) on the active database connection.
      ['Mod+Shift+Enter', () => void import('../modules/database/dbActions').then((m) => m.runEditorSelection())],
      ['Ctrl+`', whenWorkspace(() => void focusOrCreateTerminal())],
      ['Mod+Alt+L', whenWorkspace(() => void import('../modules/claudeCode/ask').then((m) => m.sendToClaude()))],
      ['Mod+Alt+K', whenWorkspace(() => void toggleBookmarkHere())],
      ['Mod+Alt+J', whenWorkspace(() => void goToNextBookmark())],
      ['F5', whenWorkspace(startDebugging)],
      ['Shift+F5', stopDebugging],
      ['F9', whenWorkspace(() => void toggleBreakpointHere())],
      ['F10', () => stepDebugger('next')],
      ['F11', () => stepDebugger('stepIn')],
      ['Shift+F11', () => stepDebugger('stepOut')],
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
            {pullsOpen && workspace ? (
              <Suspense fallback={null}>
                <PullRequests />
              </Suspense>
            ) : null}
            {history && workspace ? (
              <Suspense fallback={null}>
                {history.saves ? (
                  <LocalHistory key={`${history.repo}/${history.path}`} repo={history.repo} path={history.path} />
                ) : (
                  <FileHistory key={`${history.repo}/${history.path}`} repo={history.repo} path={history.path} />
                )}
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
            <RightPanel />
          </>
        ) : null}
      </div>
      <ClaudeStage />
      <StatusBar />
      {quickOpen && workspace ? <QuickOpen /> : null}
      {languagePicker && workspace ? <LanguagePicker /> : null}
      {picker ? (
        <Suspense fallback={null}>
          <Pickers key={picker} />
        </Suspense>
      ) : null}
      {branchPicker && workspace ? (
        <Suspense fallback={null}>
          <BranchPicker />
        </Suspense>
      ) : null}
      {accounts && workspace ? (
        <Suspense fallback={null}>
          <AccountDialog />
        </Suspense>
      ) : null}
      {settings ? (
        <Suspense fallback={null}>
          <SettingsDialog />
        </Suspense>
      ) : null}
      <DialogHost />
      <div className="corner">
        <UpdateCard />
        <Popups />
      </div>
      <ContextMenuHost />
    </div>
  );
}

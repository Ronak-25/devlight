import { runningInTauri } from '../../services/ipc';
import { setPicker, setQuickOpen, setLanguagePicker, focusSearch, setApiEnabled, setApiOpen, setBottomView, useUiStore, type BottomView } from '../../stores/ui';
import { useLayoutStore } from '../../stores/layout';
import { useWorkspaceStore } from '../../stores/workspace';
import { openClaudeChat } from '../ai/aiActions';
import { closeActiveTab, closeOtherTabs, goToPlace, reopenClosedTab, saveActive, saveAll, toggleSplit } from '../editor/editorApi';
import { useEditorStore } from '../editor/editorStore';
import * as git from '../git/gitActions';
import { copyText, REVEAL_LABEL, revealInFinder } from '../../utils/system';
import { openAccounts } from '../git/account';
import { repoOf, useGitStore } from '../git/gitStore';
import { formatDocument, onSymbol } from '../lsp/lspEntry';
import { runTestHere, startDebugging, stopDebugging, toggleBreakpointHere } from '../debug/debugKeys';
import { shownKeys } from '../settings/customKeys';
import { openSettings, openShortcuts } from '../settings/openSettings';
import { usePlaces } from '../editor/places';
import { useCodeStore } from '../claudeCode/codeStore';
import { goToNextBookmark, toggleBookmarkHere } from '../todos/bookmarks';
import { isCsvPath, togglePreview, togglePreviewToSide } from '../markdown/previewActions';
import { FONT_SIZE_RANGE, stepZoom, updateSettings, useSettingsStore } from '../settings/settingsStore';
import { focusOrCreateTerminal, newTerminal, splitTerminal } from '../terminal/terminalActions';
import { openTool, TOOLS } from '../tools/toolsStore';
import type { PickItem } from './PickList';

export interface Command extends PickItem {
  run: () => void;
}

const showBottom = (view: BottomView): void => {
  setBottomView(view);
  const layout = useLayoutStore.getState();
  if (!layout.visible.bottom) layout.toggle('bottom');
};

/** What can be done right now, by name. Built each time the palette opens. */
export function commands(): Command[] {
  const out: Command[] = [];
  const set = useSettingsStore.getState();
  const add = (name: string, run: () => void, keys?: string, detail?: string): void =>
    void out.push({ key: name, name, run, ...(keys ? { keys: shownKeys(keys, set.keys) } : {}), ...(detail ? { detail } : {}) });
  const s = useEditorStore.getState();
  const file = s.panes[s.focused]?.active ?? null;
  const meta = file ? s.meta[file] : undefined;
  const text = Boolean(meta && !meta.image);
  const project = useWorkspaceStore.getState().current !== null;
  const g = useGitStore.getState();
  const repo = g.view === 'repo';
  const layout = useLayoutStore.getState();
  const size = (by: number) => () => updateSettings({ fontSize: Math.min(FONT_SIZE_RANGE[1], Math.max(FONT_SIZE_RANGE[0], set.fontSize + by)) });

  if (project) {
    add('Go to File', () => setQuickOpen(true), '⌘P');
    if (text) add('Go to Symbol in File', () => setPicker('symbols'), '⇧⌘O');
    add('Search in Files', () => {
      if (!layout.visible.explorer) layout.toggle('explorer');
      focusSearch();
    }, '⇧⌘F');
    add('New File', () => void import('../explorer/fileActions').then((m) => m.newFileNearActive()), '⌘N');
  }
  if (text) {
    add('Save', () => void saveActive(), '⌘S');
    if (!meta?.readonly) add('Format Document', () => void formatDocument(), '⇧⌥F');
    add('Go to Definition', () => void onSymbol('goToDefinition'), 'F12');
    add('Find All References', () => void onSymbol('findReferences'), '⇧F12');
    if (!meta?.readonly) {
      add('Rename Symbol', () => void onSymbol('renameSymbol'), 'F2');
      add('Quick Fix', () => void onSymbol('quickFix'), '⌘.');
    }
    add('Change Language Mode', () => setLanguagePicker(true));
  }
  if (file) {
    add('Save All', () => void saveAll({ format: true }), '⌥⌘S');
    add('Close Tab', () => void closeActiveTab(), '⌘W');
    add('Close Other Tabs', () => void closeOtherTabs(), '⌥⌘T');
    add('Split Editor', () => void toggleSplit(), '⌘\\');
  }
  if (project) add('Reopen Closed Tab', () => void reopenClosedTab(), '⇧⌘T');
  const places = usePlaces.getState();
  if (places.back) add('Go Back', () => void goToPlace(-1), '⌃-');
  if (places.forward) add('Go Forward', () => void goToPlace(1), '⌃⇧-');
  if (file && isCsvPath(file)) add('CSV: Switch Between Table and Text', () => togglePreview(file), '⇧⌘V');
  if (file && meta?.languageId === 'markdown') {
    add('Markdown: Switch Between Source and Preview', () => togglePreview(file), '⇧⌘V');
    add('Markdown: Preview to the Side', () => togglePreviewToSide());
    add('Markdown: Export as PDF', () => void import('../markdown/pdf').then((m) => m.exportPdf(file)));
  }
  if (file && repoOf(g.repos, file)) {
    add('Git: File History', () => git.openFileHistory(file));
    if (text) {
      add('Git: Show or Hide Authors of Lines', () => void import('../editor/gitMarksController').then((m) => m.toggleBlame(file)), undefined, 'blame');
      add('Git: Open Line on GitHub', () => void import('../editor/gitMarksController').then((m) => m.openCursorLineOnGithub()));
    }
  }
  if (text && file) add('File: Saved Versions', () => git.openLocalHistory(file));
  if (project && file) add(`File: ${REVEAL_LABEL}`, () => revealInFinder(file));
  if (project) add('Git: Show Source Control', () => git.showSourceControl(), '⌃⇧G');
  if (repo) {
    add('Git: Show Graph', () => git.openGraph());
    add('Git: GitHub Accounts', openAccounts);
    add('Git: Pull Requests', () => git.openPullRequests());
    add('Git: Write Commit Message with Claude', () => {
      git.showSourceControl();
      void import('../git/commitMessage').then((m) => m.writeMessage());
    });
    add('Git: Switch Branch', () => git.openBranchPicker());
    const { head } = g.status?.branch ?? { head: null };
    if (head) add('Git: Copy Branch Name', () => copyText(head, 'the branch name'));
    add('Git: Create Branch', () => void git.promptCreateBranch());
    add('Git: Create Branch From', () => git.openCreateBranchFrom());
    add('Git: Pull', () => void git.pull());
    add('Git: Push', () => void git.push());
    add('Git: Fetch', () => void git.fetchRemote());
    add('Git: Stash Changes', () => void git.stashChanges());
    add('Git: Pop Latest Stash', () => void git.popStash());
    add('Git: Undo Last Commit', () => void git.undoLastCommit());
    add('Git: Refresh', () => void git.refreshAll());
  }
  if (project) {
    add('Terminal: Show', () => void focusOrCreateTerminal(), '⌃`');
    add('Terminal: New', () => {
      showBottom('terminal');
      void newTerminal();
    });
    add('Terminal: Split', () => {
      showBottom('terminal');
      void splitTerminal();
    });
    if (text) {
      add('Tests: Run the Test at the Cursor', () => void runTestHere());
      add('Tests: Run All in This File', () => void runTestHere(true));
    }
    add('Tests: Show Results', () => showBottom('tests'));
    add('Debug: Start or Continue', startDebugging, 'F5');
    add('Debug: Stop', stopDebugging, '⇧F5');
    if (text) add('Debug: Add or Remove a Breakpoint', () => void toggleBreakpointHere(), 'F9');
    add('Debug: Show', () => showBottom('debug'));
    add('Show Problems', () => showBottom('problems'));
    add('Show Tasks', () => showBottom('tasks'));
    add('Show Database', () => showBottom('database'));
    add('Show Resources (CPU and Memory)', () => showBottom('resources'));
  }
  for (const [id, name, hint] of TOOLS) add(`Tools: ${name}`, () => openTool(id), undefined, hint);
  add('Settings', openSettings, '⌘,');
  add('Keyboard Shortcuts', openShortcuts);
  add('Claude: Open Chat', openClaudeChat, '⌘L');
  add('Claude Code: Open', () => layout.showRight('code'));
  if (project) {
    add('Claude Code: Send Selection or File', () => void import('../claudeCode/ask').then((m) => m.sendToClaude()), '⌥⌘L');
    add('Claude Code: Review Changes', () => {
      layout.showRight('code');
      useCodeStore.setState({ review: true });
    });
    if (text) add('Bookmark: Add or Remove on This Line', () => void toggleBookmarkHere(), '⌥⌘K');
    add('Bookmark: Go to Next', () => void goToNextBookmark(), '⌥⌘J');
    add('Show To-dos and Bookmarks', () => showBottom('todos'));
  }
  add(set.notifications ? 'Notifications: Turn Off' : 'Notifications: Turn On', () => updateSettings({ notifications: !set.notifications }));
  add('POSTMAN: Open API Testing', () => (useUiStore.getState().apiEnabled ? setApiOpen(true) : setApiEnabled(true)));
  add(layout.visible.explorer ? 'View: Hide Sidebar' : 'View: Show Sidebar', () => layout.toggle('explorer'), '⌘B');
  add(layout.visible.bottom ? 'View: Hide Bottom Panel' : 'View: Show Bottom Panel', () => layout.toggle('bottom'), '⌘J');
  add('View: Zoom In', () => stepZoom(1), '⌘=');
  add('View: Zoom Out', () => stepZoom(-1), '⌘-');
  if (set.zoom !== 100) add('View: Zoom to 100%', () => stepZoom(0), '⌘0');
  add('View: Larger Editor Text', size(1));
  add('View: Smaller Editor Text', size(-1));
  add(set.theme === 'dark' ? 'View: Light Theme' : 'View: Dark Theme', () => updateSettings({ theme: set.theme === 'dark' ? 'light' : 'dark' }));
  if (!set.followSystem) add('View: Follow the Mac Theme', () => updateSettings({ followSystem: true }));
  add(set.pathBar ? 'Path Bar: Hide' : 'Path Bar: Show', () => updateSettings({ pathBar: !set.pathBar }));
  add(set.stickyScroll ? 'Function Name While Scrolling: Hide' : 'Function Name While Scrolling: Show', () => updateSettings({ stickyScroll: !set.stickyScroll }));
  add(set.wordWrap ? 'Word Wrap: Turn Off' : 'Word Wrap: Turn On', () => updateSettings({ wordWrap: !set.wordWrap }), '⌥Z');
  add(set.formatOnSave ? 'Format on Save: Turn Off' : 'Format on Save: Turn On', () => updateSettings({ formatOnSave: !set.formatOnSave }));
  add(set.lineAuthor ? 'Author of the Current Line: Hide' : 'Author of the Current Line: Show', () => updateSettings({ lineAuthor: !set.lineAuthor }));
  add(set.diffLayout === 'split' ? 'Changes: Show in One Column' : 'Changes: Show Side by Side', () =>
    updateSettings({ diffLayout: set.diffLayout === 'split' ? 'unified' : 'split' }),
  );
  add('Open Folder', () => void useWorkspaceStore.getState().pick(), '⌘O');
  if (runningInTauri()) {
    add('New Window', () => void import('../../services/workspace').then((m) => m.workspaceService.newWindow()), '⇧⌘N');
    add('Terminal: Install the “devlite” Command', () => void import('./updates').then((m) => m.installCommand()));
    add('Check for Updates', () => void import('./updates').then((m) => m.checkForUpdates()));
  }
  return out;
}

/** The last commands used, newest first: they lead the list until something is typed. */
let recent: string[] = [];
export function used(key: string): void {
  recent = [key, ...recent.filter((k) => k !== key)].slice(0, 5);
}
export function recentFirst(list: readonly Command[]): Command[] {
  const at = (c: Command): number => {
    const i = recent.indexOf(c.key);
    return i < 0 ? recent.length : i;
  };
  return [...list].sort((a, b) => at(a) - at(b));
}

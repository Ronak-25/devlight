import { memo, useLayoutEffect, useRef, type MouseEvent } from 'react';
import { OverlayScrollbar } from '../../components/OverlayScrollbar';
import { activateTab, closeTab, closeTabGroup } from './editorActions';
import { openContextMenu } from '../../components/ContextMenu';
import { newFileNearActive } from '../explorer/fileActions';
import { notify } from '../../stores/notify';
import { useWorkspaceStore } from '../../stores/workspace';
import { relativeTo } from '../../utils/path';
import { useEditorStore } from './editorStore';
import { baseName, parentPath } from '../../utils/path';
import { fileIconKey } from '../explorer/fileIcon';
import { REVEAL_LABEL, revealInFinder } from '../../utils/system';
import { isBlamed, toggleBlame } from './gitMarksController';
import { pendingFocus } from './registry';
import { repoOf, useGitStore } from '../git/gitStore';
import { closeDiff, closeFileHistory, hideDiff, openFileHistory, openLocalHistory, showDiff } from '../git/gitActions';
import { closeApiTab, setApiOpen, useUiStore } from '../../stores/ui';

const NO_TABS: string[] = [];

function copyText(text: string): void {
  void navigator.clipboard.writeText(text).then(
    () => notify('Copied to the clipboard'),
    () => notify('Could not copy to the clipboard'),
  );
}

/** Every tab of the pane. Asks about unsaved files; Cancel keeps the rest open. */
async function closeAll(pane: number): Promise<void> {
  if (!(await closeTabGroup(pane, '', 'all')) || pane !== 0) return;
  if (useGitStore.getState().diff) closeDiff();
  if (useUiStore.getState().apiTab) closeApiTab();
}

/** Right-click on a file tab: VS Code's tab menu. */
function openTabMenu(e: MouseEvent, pane: number, path: string, tabs: readonly string[]): void {
  e.preventDefault();
  const i = tabs.indexOf(path);
  const root = useWorkspaceStore.getState().current?.root;
  openContextMenu(e.clientX, e.clientY, [
    { label: 'Close', hint: '⌘W', run: () => void closeTab(pane, path) },
    { label: 'Close Others', hint: '⌥⌘T', disabled: tabs.length < 2, run: () => void closeTabGroup(pane, path, 'others') },
    { label: 'Close to the Right', disabled: i === tabs.length - 1, run: () => void closeTabGroup(pane, path, 'right') },
    { label: 'Close Saved', run: () => void closeTabGroup(pane, path, 'saved') },
    'separator',
    { label: 'File History', disabled: !repoOf(useGitStore.getState().repos, path), run: () => openFileHistory(path) },
    { label: isBlamed(path) ? 'Hide Authors of Lines' : 'Show Authors of Lines', disabled: !repoOf(useGitStore.getState().repos, path) || useEditorStore.getState().meta[path]?.image === true, run: () => toggleBlame(path) },
    { label: 'Saved Versions', disabled: !root || useEditorStore.getState().meta[path]?.image === true, run: () => openLocalHistory(path) },
    { label: REVEAL_LABEL, disabled: !root, run: () => revealInFinder(path) },
    { label: 'Copy Path', run: () => copyText(path) },
    { label: 'Copy Relative Path', disabled: !root, run: () => copyText(root ? relativeTo(path, root) : path) },
    'separator',
    { label: 'Close All Tabs', run: () => void closeAll(pane) },
  ]);
}

function TabBarImpl({ pane }: { pane: number }) {
  const strip = useRef<HTMLDivElement>(null);
  const tabs = useEditorStore((s) => s.panes[pane]?.tabs ?? NO_TABS);
  const active = useEditorStore((s) => s.panes[pane]?.active ?? null);
  const meta = useEditorStore((s) => s.meta);
  // The open diff is a tab of the first pane, as in VS Code.
  const diff = useGitStore((s) => (pane === 0 ? s.diff : null));
  const diffShown = useGitStore((s) => s.diffShown);
  // POSTMAN is the first tab of the first pane while it is open or kept behind a file.
  const apiTab = useUiStore((s) => pane === 0 && s.apiEnabled && s.apiTab);
  const apiShown = useUiStore((s) => s.apiOpen);

  // The tab in front is always in full view: when it changes, and when the line gets narrower.
  const front = apiShown ? 'api' : diff && diffShown ? 'diff' : active;
  useLayoutEffect(() => {
    const el = strip.current;
    if (!el) return;
    const reveal = (): void => {
      const tab = el.querySelector<HTMLElement>('.tab.is-active');
      if (!tab) return;
      const box = el.getBoundingClientRect();
      const r = tab.getBoundingClientRect();
      if (r.left < box.left) el.scrollLeft += r.left - box.left;
      else if (r.right > box.right) el.scrollLeft += Math.min(r.right - box.right, r.left - box.left);
    };
    reveal();
    let width = el.clientWidth;
    const resize = new ResizeObserver(() => {
      if (el.clientWidth < width) reveal();
      width = el.clientWidth;
    });
    resize.observe(el);
    return () => resize.disconnect();
  }, [front, tabs]);

  if (tabs.length === 0 && !diff && !apiTab) return <div className="tabbar tabbar--empty" />;

  const postmanTab = apiTab ? (
    <div
      key="__postman"
      role="tab"
      aria-selected={apiShown}
      className={`tab tab--api ${apiShown ? 'is-active' : ''}`}
      title="POSTMAN: API testing"
      onClick={() => {
        hideDiff();
        setApiOpen(true);
      }}
      onAuxClick={(e) => e.button === 1 && closeApiTab()}
    >
      <span className="tab__icon tab__api-icon" aria-hidden="true" />
      <span className="tab__name">POSTMAN</span>
      <button
        type="button"
        className="tab__close"
        aria-label="Close POSTMAN tab"
        onClick={(e) => {
          e.stopPropagation();
          closeApiTab();
        }}
      >
        <span className="tab__x">×</span>
      </button>
    </div>
  ) : null;

  const diffName = diff ? baseName(diff.path) : '';
  const diffHint = diff?.claude ? 'Claude’s changes' : diff?.commit ? diff.commit.hash.slice(0, 7) : diff?.staged ? 'Index' : 'Working Tree';
  const diffTab = diff ? (
    <div
      key="__diff"
      role="tab"
      aria-selected={diffShown && !apiShown}
      className={`tab tab--diff ${diffShown && !apiShown ? 'is-active' : ''}`}
      title={`${diff.path} (${diffHint})`}
      onClick={showDiff}
      onAuxClick={(e) => e.button === 1 && closeDiff()}
    >
      <span className="tree-row__icon tab__icon" data-icon={fileIconKey(diffName, 'file', false)} aria-hidden="true" />
      <span className="tab__name">{diffName}</span>
      <span className="tab__hint">{diffHint}</span>
      <button
        type="button"
        className="tab__close"
        aria-label={`Close diff of ${diffName}`}
        onClick={(e) => {
          e.stopPropagation();
          closeDiff();
        }}
      >
        <span className="tab__x">×</span>
      </button>
    </div>
  ) : null;

  const names = tabs.map((t) => meta[t]?.name ?? baseName(t));
  const behind = (diff !== null && diffShown) || apiShown;
  const count = tabs.length + (diff ? 1 : 0) + (apiTab ? 1 : 0);
  const fileInFront = (path: string): boolean => path === active && !behind;
  return (
    <div className="tabbar">
      <div className="tabbar__strip">
      <div
        className="tabbar__tabs"
        role="tablist"
        ref={strip}
        onWheel={(e) => {
          // A plain wheel scrolls the tabs sideways, as in VS Code.
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
        }}
      >
      {postmanTab}
      {tabs.map((path, i) => {
        const m = meta[path];
        const name = names[i] ?? '';
        const duplicate = names.indexOf(name) !== i || names.lastIndexOf(name) !== i;
        return (
          <div
            key={path}
            role="tab"
            aria-selected={fileInFront(path)}
            className={`tab ${fileInFront(path) ? 'is-active' : ''} ${m?.dirty ? 'is-dirty' : ''}`}
            title={path}
            onClick={() => {
              hideDiff();
              closeFileHistory();
              setApiOpen(false);
              pendingFocus.add(pane);
              activateTab(pane, path);
            }}
            onAuxClick={(e) => e.button === 1 && void closeTab(pane, path)}
            onContextMenu={(e) => openTabMenu(e, pane, path, tabs)}
          >
            <span className="tree-row__icon tab__icon" data-icon={fileIconKey(name, 'file', false)} aria-hidden="true" />
            <span className="tab__name">{name}</span>
            {duplicate ? <span className="tab__hint">{baseName(parentPath(path))}</span> : null}
            {m?.conflict && m.conflict !== 'none' ? <span className="tab__warn" title="Changed on disk">!</span> : null}
            <button
              type="button"
              className="tab__close"
              aria-label={`Close ${name}`}
              onClick={(e) => {
                e.stopPropagation();
                void closeTab(pane, path);
              }}
            >
              <span className="tab__dot">●</span>
              <span className="tab__x">×</span>
            </button>
          </div>
        );
      })}
      {diffTab}
      {/* New file, after the last tab (like a browser's new tab). */}
      <button
        type="button"
        className="tabbar__new"
        aria-label="New File"
        title="New File (⌘N)"
        onClick={() => void newFileNearActive()}
      />
      </div>
      <OverlayScrollbar target={strip} />
      </div>
      {/* At the end of the line, whatever is scrolled. */}
      {count > 1 ? (
        <div className="tabbar__actions">
          <button type="button" className="tabbar__closeall" title="Close All Tabs" aria-label="Close All Tabs" onClick={() => void closeAll(pane)}>
            <span>Close All</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

export const TabBar = memo(TabBarImpl);

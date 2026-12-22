import { memo, useRef } from 'react';
import { OverlayScrollbar } from '../../components/OverlayScrollbar';
import { activateTab, closeTab } from './editorActions';
import { useEditorStore } from './editorStore';
import { baseName, parentPath } from '../../utils/path';
import { fileIconKey } from '../explorer/fileIcon';
import { pendingFocus } from './registry';
import { showPreview, showSource, usePreviewStore } from '../markdown/previewActions';
import { useGitStore } from '../git/gitStore';
import { closeDiff, hideDiff, showDiff } from '../git/gitActions';
import { closeApiTab, setApiOpen, useUiStore } from '../../stores/ui';

const NO_TABS: string[] = [];

function TabBarImpl({ pane }: { pane: number }) {
  const strip = useRef<HTMLDivElement>(null);
  const tabs = useEditorStore((s) => s.panes[pane]?.tabs ?? NO_TABS);
  const active = useEditorStore((s) => s.panes[pane]?.active ?? null);
  const meta = useEditorStore((s) => s.meta);
  const inlinePreview = usePreviewStore((s) => (active ? s.inline[active] === true : false));
  // The open diff is a tab of the first pane, as in VS Code.
  const diff = useGitStore((s) => (pane === 0 ? s.diff : null));
  const diffShown = useGitStore((s) => s.diffShown);
  // POSTMAN is the first tab of the first pane while it is open or kept behind a file.
  const apiTab = useUiStore((s) => pane === 0 && s.apiEnabled && s.apiTab);
  const apiShown = useUiStore((s) => s.apiOpen);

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
  const diffTab = diff ? (
    <div
      key="__diff"
      role="tab"
      aria-selected={diffShown && !apiShown}
      className={`tab tab--diff ${diffShown && !apiShown ? 'is-active' : ''}`}
      title={`${diff.path} (${diff.staged ? 'Index' : 'Working Tree'})`}
      onClick={showDiff}
      onAuxClick={(e) => e.button === 1 && closeDiff()}
    >
      <span className="tree-row__icon tab__icon" data-icon={fileIconKey(diffName, 'file', false)} aria-hidden="true" />
      <span className="tab__name">{diffName}</span>
      <span className="tab__hint">{diff.staged ? 'Index' : 'Working Tree'}</span>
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
  const activeIsMarkdown = !behind && active !== null && meta[active]?.languageId === 'markdown';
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
              setApiOpen(false);
              pendingFocus.add(pane);
              activateTab(pane, path);
            }}
            onAuxClick={(e) => e.button === 1 && void closeTab(pane, path)}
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
      </div>
      <OverlayScrollbar target={strip} />
      </div>
      {activeIsMarkdown ? (
        <div className="tabbar__actions">
          {/* Preview (the default for Markdown) or the source, in the same place. ⇧⌘V switches. */}
          <div className="tabbar__switch" role="group" aria-label="Markdown view">
            <button
              type="button"
              className={`tabbar__seg tabbar__preview ${inlinePreview ? 'is-on' : ''}`}
              title="Preview (⇧⌘V)"
              aria-pressed={inlinePreview}
              onClick={() => {
                hideDiff();
                if (active) showPreview(active);
              }}
            >
              Preview
            </button>
            <button
              type="button"
              className={`tabbar__seg tabbar__source ${inlinePreview ? '' : 'is-on'}`}
              title="Markdown source (⇧⌘V)"
              aria-pressed={!inlinePreview}
              onClick={() => {
                hideDiff();
                if (active) showSource(active);
              }}
            >
              Source
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export const TabBar = memo(TabBarImpl);

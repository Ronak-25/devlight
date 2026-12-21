import { memo } from 'react';
import { activateTab, closeTab } from './editorActions';
import { useEditorStore } from './editorStore';
import { baseName, parentPath } from '../../utils/path';
import { fileIconKey } from '../explorer/fileIcon';
import { pendingFocus } from './registry';
import { togglePreview, usePreviewStore } from '../markdown/previewActions';
import { useGitStore } from '../git/gitStore';
import { closeDiff, hideDiff, showDiff } from '../git/gitActions';

const NO_TABS: string[] = [];

function TabBarImpl({ pane }: { pane: number }) {
  const tabs = useEditorStore((s) => s.panes[pane]?.tabs ?? NO_TABS);
  const active = useEditorStore((s) => s.panes[pane]?.active ?? null);
  const meta = useEditorStore((s) => s.meta);
  const inlinePreview = usePreviewStore((s) => (active ? s.inline[active] === true : false));
  // The open diff is a tab of the first pane, as in VS Code.
  const diff = useGitStore((s) => (pane === 0 ? s.diff : null));
  const diffShown = useGitStore((s) => s.diffShown);

  if (tabs.length === 0 && !diff) return <div className="tabbar tabbar--empty" />;

  const diffName = diff ? baseName(diff.path) : '';
  const diffTab = diff ? (
    <div
      key="__diff"
      role="tab"
      aria-selected={diffShown}
      className={`tab tab--diff ${diffShown ? 'is-active' : ''}`}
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
  const activeIsMarkdown = !(diff && diffShown) && active !== null && meta[active]?.languageId === 'markdown';
  const fileInFront = (path: string): boolean => path === active && !(diff && diffShown);
  return (
    <div className="tabbar">
      <div className="tabbar__tabs" role="tablist">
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
      {activeIsMarkdown ? (
        <div className="tabbar__actions">
          {/* Preview replaces the source in place; the button then switches back to the source. */}
          <button
            type="button"
            className={`tabbar__action ${inlinePreview ? 'tabbar__source' : 'tabbar__preview'}`}
            title={inlinePreview ? 'Show the Markdown source (⇧⌘V)' : 'Open Preview (⇧⌘V)'}
            aria-label={inlinePreview ? 'Show Source' : 'Open Preview'}
            onClick={() => {
              hideDiff();
              togglePreview(active);
            }}
          >
            {inlinePreview ? 'Source' : 'Preview'}
          </button>
        </div>
      ) : null}
    </div>
  );
}

export const TabBar = memo(TabBarImpl);

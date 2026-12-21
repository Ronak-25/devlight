import { memo } from 'react';
import { activateTab, closeTab } from './editorActions';
import { useEditorStore } from './editorStore';
import { baseName, parentPath } from '../../utils/path';
import { fileIconKey } from '../explorer/fileIcon';
import { pendingFocus } from './registry';

const NO_TABS: string[] = [];

function TabBarImpl({ pane }: { pane: number }) {
  const tabs = useEditorStore((s) => s.panes[pane]?.tabs ?? NO_TABS);
  const active = useEditorStore((s) => s.panes[pane]?.active ?? null);
  const meta = useEditorStore((s) => s.meta);

  if (tabs.length === 0) return <div className="tabbar tabbar--empty" />;

  const names = tabs.map((t) => meta[t]?.name ?? baseName(t));
  return (
    <div className="tabbar" role="tablist">
      {tabs.map((path, i) => {
        const m = meta[path];
        const name = names[i] ?? '';
        const duplicate = names.indexOf(name) !== i || names.lastIndexOf(name) !== i;
        return (
          <div
            key={path}
            role="tab"
            aria-selected={path === active}
            className={`tab ${path === active ? 'is-active' : ''} ${m?.dirty ? 'is-dirty' : ''}`}
            title={path}
            onClick={() => {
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
    </div>
  );
}

export const TabBar = memo(TabBarImpl);

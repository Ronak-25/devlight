import { Explorer } from '../explorer/Explorer';
import { SearchView } from '../search/SearchView';
import { lazy, Suspense } from 'react';
import { setApiOpen, setSidebar, useUiStore, type SidebarView } from '../../stores/ui';
import { changeCount, useGitStore } from '../git/gitStore';
import { openSettings } from '../settings/openSettings';
import { useLayoutStore } from '../../stores/layout';

const SourceControlView = lazy(() => import('../git/SourceControlView').then((m) => ({ default: m.SourceControlView })));

const VIEWS: ReadonlyArray<readonly [SidebarView, string]> = [
  ['explorer', 'Explorer'],
  ['search', 'Search'],
  ['git', 'Source Control'],
];

/** Like VS Code's activity bar: the open view's icon closes the sidebar, any other icon opens it on that view. */
function pickView(id: SidebarView, current: SidebarView, open: boolean): void {
  const layout = useLayoutStore.getState();
  if (open && id === current) {
    layout.toggle('explorer');
    return;
  }
  setSidebar(id);
  if (!open) layout.toggle('explorer');
}

export function Sidebar({ root, open = true }: { root: string | null; open?: boolean }) {
  const view = useUiStore((s) => s.sidebar);
  const changes = useGitStore((s) => changeCount(s.status));
  const apiEnabled = useUiStore((s) => s.apiEnabled);
  const apiOpen = useUiStore((s) => s.apiOpen);
  return (
    <section className="panel sidebar" aria-label="Sidebar">
      {/* Activity bar: the tabs are drawn as icons (data-view picks the icon; the text stays as the name). */}
      <header className="panel__header sidebar__tabs" role="tablist">
        {VIEWS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={open && view === id}
            className={`sidebar__tab ${open && view === id ? 'is-active' : ''}`}
            data-view={id}
            title={open && view === id ? `${label} (click to hide the sidebar)` : label}
            onClick={() => pickView(id, view, open)}
          >
            {label}
            {id === 'git' && changes > 0 ? <span className="count">{changes > 999 ? '999+' : changes}</span> : null}
          </button>
        ))}
        {/* Only while API Testing is turned on: shows or hides its view over the editor. */}
        {apiEnabled ? (
          <button
            type="button"
            className={`sidebar__tab sidebar__tab--api ${apiOpen ? 'is-active' : ''}`}
            data-view="api"
            aria-pressed={apiOpen}
            title={apiOpen ? 'Hide POSTMAN' : 'POSTMAN'}
            onClick={() => setApiOpen(!apiOpen)}
          >
            POSTMAN
          </button>
        ) : null}
        <button type="button" className="sidebar__tab sidebar__tab--settings" data-view="settings" title="Settings (⌘,)" onClick={openSettings}>
          Settings
        </button>
      </header>
      {open ? (
        <div className="sidebar__card">
          <h2 className="sidebar__title">{VIEWS.find(([id]) => id === view)?.[1]}</h2>
          <div className="panel__body">
            {!root ? (
              <p className="muted pad">Open a folder to see its files here.</p>
            ) : view === 'explorer' ? (
              <Explorer root={root} />
            ) : view === 'search' ? (
              <SearchView />
            ) : (
              <Suspense fallback={null}>
                <SourceControlView />
              </Suspense>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}

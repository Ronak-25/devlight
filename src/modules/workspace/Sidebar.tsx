import { Explorer } from '../explorer/Explorer';
import { SearchView } from '../search/SearchView';
import { lazy, Suspense } from 'react';
import { setSidebar, useUiStore, type SidebarView } from '../../stores/ui';
import { changeCount, useGitStore } from '../git/gitStore';

const SourceControlView = lazy(() => import('../git/SourceControlView').then((m) => ({ default: m.SourceControlView })));

const VIEWS: ReadonlyArray<readonly [SidebarView, string]> = [
  ['explorer', 'Explorer'],
  ['search', 'Search'],
  ['git', 'Source Control'],
];

export function Sidebar({ root }: { root: string | null }) {
  const view = useUiStore((s) => s.sidebar);
  const changes = useGitStore((s) => changeCount(s.status));
  return (
    <section className="panel sidebar" aria-label="Sidebar">
      {/* Activity bar: the tabs are drawn as icons (data-view picks the icon; the text stays as the name). */}
      <header className="panel__header sidebar__tabs" role="tablist">
        {VIEWS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={view === id}
            className={`sidebar__tab ${view === id ? 'is-active' : ''}`}
            data-view={id}
            title={label}
            onClick={() => setSidebar(id)}
          >
            {label}
            {id === 'git' && changes > 0 ? <span className="count">{changes > 999 ? '999+' : changes}</span> : null}
          </button>
        ))}
      </header>
      <div className="sidebar__card">
        <h2 className="sidebar__title">{VIEWS.find(([id]) => id === view)?.[1]}</h2>
        <div className="panel__body">
          {!root ? (
            <p className="muted pad">No folder open.</p>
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
    </section>
  );
}

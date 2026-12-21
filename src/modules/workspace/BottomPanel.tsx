import { setBottomView, useUiStore, type BottomView } from '../../stores/ui';
import { TerminalPanel } from '../terminal/TerminalPanel';
import { closeTerminal, newTerminal } from '../terminal/terminalActions';
import { useTerminalStore } from '../terminal/terminalStore';
import { TasksView } from '../tasks/TasksView';
import { RuntimesView } from '../runtimes/RuntimesView';
import { lazy, Suspense } from 'react';
import { problemCounts, useLspStore } from '../lsp/lspStore';

// Loaded with the language-server chunk, on first use.
const ProblemsView = lazy(() => import('../lsp/ProblemsView').then((m) => ({ default: m.ProblemsView })));
const ReferencesView = lazy(() => import('../lsp/ReferencesView').then((m) => ({ default: m.ReferencesView })));
// Database panel (Phase 8): its own chunk, loaded when the tab is first opened.
const DatabaseView = lazy(() => import('../database/DatabaseView'));
// Resources panel (Phase 9): measures only while shown.
const ResourcesView = lazy(() => import('../resources/ResourcesView').then((m) => ({ default: m.ResourcesView })));

const VIEWS: ReadonlyArray<readonly [BottomView, string]> = [
  ['terminal', 'Terminal'],
  ['problems', 'Problems'],
  ['references', 'References'],
  ['tasks', 'Tasks'],
  ['runtimes', 'Runtimes'],
  ['database', 'Database'],
  ['resources', 'Resources'],
];

export function BottomPanel({ hasWorkspace }: { hasWorkspace: boolean }) {
  const view = useUiStore((s) => s.bottom);
  const activeTerminal = useTerminalStore((s) => s.active);
  const activeTitle = useTerminalStore((s) => s.tabs.find((t) => t.id === s.active)?.title ?? null);
  const terminalCount = useTerminalStore((s) => s.tabs.length);
  const problemTotal = useLspStore((s) => {
    const c = problemCounts(s);
    return c.errors + c.warnings;
  });
  return (
    <section className="panel shell__bottom" aria-label="Bottom panel">
      <header className="panel__header sidebar__tabs" role="tablist">
        {VIEWS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            data-view={id}
            title={label}
            aria-selected={view === id}
            className={`sidebar__tab ${view === id ? 'is-active' : ''}`}
            onClick={() => setBottomView(id)}
          >
            {label}
            {id === 'problems' && problemTotal > 0 ? <span className="count">{problemTotal}</span> : null}
          </button>
        ))}
        {view === 'terminal' && hasWorkspace ? (
          <div className="panel__actions terminal-actions">
            {/* With one terminal there is no list, so its name shows here (as in VS Code). */}
            {terminalCount === 1 && activeTitle ? <span className="terminal-actions__name">{activeTitle}</span> : null}
            <button type="button" className="icon-btn terminal-actions__new" title="New terminal (⌃`)" onClick={() => void newTerminal()}>
              +
            </button>
            <button
              type="button"
              className="icon-btn terminal-actions__kill"
              title="Kill Terminal"
              aria-label="Kill Terminal"
              disabled={activeTerminal === null}
              onClick={() => {
                if (activeTerminal !== null) void closeTerminal(activeTerminal);
              }}
            />
          </div>
        ) : null}
      </header>
      <div className="panel__body">
        {!hasWorkspace && view !== 'runtimes' && view !== 'database' && view !== 'resources' ? (
          <p className="muted pad">Open a folder to use the terminal and tasks.</p>
        ) : view === 'terminal' ? (
          <TerminalPanel />
        ) : view === 'problems' ? (
          <Suspense fallback={null}>
            <ProblemsView />
          </Suspense>
        ) : view === 'references' ? (
          <Suspense fallback={null}>
            <ReferencesView />
          </Suspense>
        ) : view === 'tasks' ? (
          <TasksView />
        ) : view === 'resources' ? (
          <Suspense fallback={null}>
            <ResourcesView />
          </Suspense>
        ) : view === 'database' ? (
          <Suspense fallback={null}>
            <DatabaseView />
          </Suspense>
        ) : (
          <RuntimesView />
        )}
      </div>
    </section>
  );
}

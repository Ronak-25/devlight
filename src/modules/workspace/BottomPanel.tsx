import { setBottomView, useUiStore, type BottomView } from '../../stores/ui';
import { useLayoutStore } from '../../stores/layout';
import { TerminalPanel } from '../terminal/TerminalPanel';
import { closeTerminal, newTerminal, splitTerminal } from '../terminal/terminalActions';
import { setFinding, useTerminalStore } from '../terminal/terminalStore';
import { TasksView } from '../tasks/TasksView';
import { RuntimesView } from '../runtimes/RuntimesView';
import { lazy, Suspense } from 'react';
import { problemCounts, useLspStore } from '../lsp/lspStore';

// Loaded with the language-server chunk, on first use.
const ProblemsView = lazy(() => import('../lsp/ProblemsView').then((m) => ({ default: m.ProblemsView })));
const ReferencesView = lazy(() => import('../lsp/ReferencesView').then((m) => ({ default: m.ReferencesView })));
// Database panel (Phase 8): its own chunk, loaded when the tab is first opened.
const DatabaseView = lazy(() => import('../database/DatabaseView'));
// Test results and the debugger: loaded with their first use.
const TestsView = lazy(() => import('../testing/TestsView'));
const DebugView = lazy(() => import('../debug/DebugView'));
// Ports, .env files and small converters.
const ToolsView = lazy(() => import('../tools/ToolsView'));
const TodosView = lazy(() => import('../todos/TodosView'));
// Resources panel (Phase 9): measures only while shown.
const ResourcesView = lazy(() => import('../resources/ResourcesView').then((m) => ({ default: m.ResourcesView })));

const VIEWS: ReadonlyArray<readonly [BottomView, string]> = [
  ['terminal', 'Terminal'],
  ['problems', 'Problems'],
  ['references', 'References'],
  ['tasks', 'Tasks'],
  ['tests', 'Tests'],
  ['debug', 'Debug'],
  ['todos', 'To-dos'],
  ['runtimes', 'Runtimes'],
  ['database', 'Database'],
  ['tools', 'Tools'],
  ['resources', 'Resources'],
];

export function BottomPanel({ hasWorkspace }: { hasWorkspace: boolean }) {
  const view = useUiStore((s) => s.bottom);
  const activeTerminal = useTerminalStore((s) => s.active);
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
            <button type="button" className="icon-btn terminal-actions__new" title="New terminal (⌃`)" onClick={() => void newTerminal()}>
              +
            </button>
            <button
              type="button"
              className="icon-btn terminal-actions__split"
              title="Split Terminal (⌘\\ in the terminal)"
              aria-label="Split Terminal"
              disabled={activeTerminal === null}
              onClick={() => void splitTerminal()}
            />
            <button
              type="button"
              className="icon-btn terminal-actions__find"
              title="Find in Terminal (⌘F)"
              aria-label="Find in Terminal"
              disabled={activeTerminal === null}
              onClick={() => setFinding(activeTerminal)}
            />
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
        <button
          type="button"
          className="icon-btn panel__hide"
          title="Close Panel (⌘J)"
          aria-label="Hide Panel"
          onClick={() => {
            if (useLayoutStore.getState().visible.bottom) useLayoutStore.getState().toggle('bottom');
          }}
        />
      </header>
      <div className="panel__body">
        {!hasWorkspace && view !== 'runtimes' && view !== 'database' && view !== 'tools' && view !== 'resources' ? (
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
        ) : view === 'tests' ? (
          <Suspense fallback={null}>
            <TestsView />
          </Suspense>
        ) : view === 'debug' ? (
          <Suspense fallback={null}>
            <DebugView />
          </Suspense>
        ) : view === 'todos' ? (
          <Suspense fallback={null}>
            <TodosView />
          </Suspense>
        ) : view === 'resources' ? (
          <Suspense fallback={null}>
            <ResourcesView />
          </Suspense>
        ) : view === 'tools' ? (
          <Suspense fallback={null}>
            <ToolsView />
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

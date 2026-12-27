import { useMemo } from 'react';
import { useWorkspaceStore } from '../../stores/workspace';
import { relativeTo } from '../../utils/path';
import { clearCheckProblems, revealProblem, runCheck } from './lspActions';
import { useLspStore, type Problem } from './lspStore';

const MAX_ROWS = 2000;
const ICON: Record<Problem['severity'], string> = { error: '⊗', warning: '⚠', info: 'ℹ', hint: '·' };
const RANK: Record<Problem['severity'], number> = { error: 0, warning: 1, info: 2, hint: 3 };

/** Language-server diagnostics plus on-demand ESLint / tsc results. Checks run only from here. */
export function ProblemsView() {
  const problems = useLspStore((s) => s.problems);
  const running = useLspStore((s) => s.checkRunning);
  const lastCheck = useLspStore((s) => s.lastCheck);
  const root = useWorkspaceStore((s) => s.current?.root ?? '');

  const files = useMemo(() => {
    const byPath = new Map<string, Problem[]>();
    for (const perPath of Object.values(problems))
      for (const [path, list] of Object.entries(perPath)) byPath.set(path, [...(byPath.get(path) ?? []), ...list]);
    return [...byPath.entries()]
      .map(([path, list]) => ({ path, list: list.sort((a, b) => RANK[a.severity] - RANK[b.severity] || a.line - b.line) }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }, [problems]);

  let rows = 0;
  const total = files.reduce((n, f) => n + f.list.length, 0);

  return (
    <div className="tasks-view problems-view">
      <div className="tasks-view__bar">
        <button type="button" className="btn btn--small" disabled={running !== null} onClick={() => void runCheck('eslint', 'file')}>
          ESLint: File
        </button>
        <button type="button" className="btn btn--small" disabled={running !== null} onClick={() => void runCheck('eslint', 'project')}>
          ESLint: Project
        </button>
        <button type="button" className="btn btn--small" disabled={running !== null} onClick={() => void runCheck('tsc', 'project')}>
          tsc --noEmit
        </button>
        <button type="button" className="btn btn--small" disabled={running !== null || !lastCheck} onClick={clearCheckProblems}>
          Clear Results
        </button>
        <span className="muted">
          {running ? `Running ${running}…` : (lastCheck?.summary ?? 'Checks use the project’s own node_modules/.bin tools and run only when clicked.')}
        </span>
      </div>
      {lastCheck?.output ? <pre className="problems-view__output">{lastCheck.output}</pre> : null}
      {total === 0 ? <p className="pad muted">No problems.</p> : null}
      {files.map(({ path, list }) => {
        if (rows >= MAX_ROWS) return null;
        return (
          <div key={path}>
            <div className="search-row search-row--file problems-view__file" title={path}>
              <span className="search-row__name">{root ? relativeTo(path, root) : path}</span>
              <span className="count">{list.length}</span>
            </div>
            {list.map((p, i) => {
              if (rows++ >= MAX_ROWS) return null;
              return (
                <div
                  key={i}
                  className={`search-row search-row--match problems-view__row is-${p.severity}`}
                  onClick={() => void revealProblem(p)}
                  title={p.message}
                >
                  <span className="problems-view__icon">{ICON[p.severity]}</span>
                  <span className="search-row__preview problems-view__message">{p.message.split('\n')[0]}</span>
                  <span className="muted problems-view__meta">
                    {p.source}
                    {p.code ? `(${p.code})` : ''} [{p.line + 1}, {p.character + 1}]
                  </span>
                  <button
                    type="button"
                    className="problems-view__fix"
                    title="Sends this problem to Claude Code"
                    onClick={(e) => {
                      e.stopPropagation();
                      void import('../claudeCode/ask').then((m) => m.fixProblem(p));
                    }}
                  >
                    Fix with Claude
                  </button>
                </div>
              );
            })}
          </div>
        );
      })}
      {total > MAX_ROWS ? <p className="pad muted">Showing the first {MAX_ROWS} of {total} problems.</p> : null}
    </div>
  );
}

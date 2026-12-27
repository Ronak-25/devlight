import './tests.scss';
import { useEffect, useState } from 'react';
import { useWorkspaceStore } from '../../stores/workspace';
import { baseName, relativeTo } from '../../utils/path';
import { openFile } from '../editor/editorApi';
import { useEditorStore } from '../editor/editorStore';
import { mayHaveTests } from './findTests';
import type { TestResult } from './reports';
import { runTests, stopTests, useTestStore } from './testStore';

const MAX_ROWS = 1000;
const time = (ms: number): string => (ms < 1 ? '<1 ms' : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

/** The first line that says what went wrong. */
const short = (t: TestResult): string => t.message.split('\n').find((l) => l.trim())?.trim() ?? '';

/** The latest test run: failures first. Clicking one goes to the line that failed. */
export default function TestsView() {
  const running = useTestStore((s) => s.running);
  const last = useTestStore((s) => s.last);
  const file = useEditorStore((s) => s.panes[s.focused]?.active ?? null);
  const language = useEditorStore((s) => (file ? s.meta[file]?.languageId : undefined));
  const root = useWorkspaceStore((s) => s.current?.root ?? '');
  const [open, setOpen] = useState<string | null>(null);
  const [raw, setRaw] = useState(false);
  useEffect(() => {
    setRaw(false);
    setOpen(last?.results[0]?.status === 'failed' ? last.results[0].name : null);
  }, [last]);

  const canRun = file !== null && language !== undefined && mayHaveTests(file, language);
  const count = (s: TestResult['status']): number => last?.results.filter((t) => t.status === s).length ?? 0;
  const [bad, good, skipped] = [count('failed'), count('passed'), count('skipped')];
  const go = (t: TestResult): void => {
    if (t.file) void openFile(t.file, t.line ? { line: t.line } : {});
  };

  return (
    <div className="tasks-view tests-view">
      <div className="tasks-view__bar">
        {running ? (
          <button type="button" className="btn btn--small" onClick={() => void stopTests()}>
            Stop
          </button>
        ) : (
          <>
            <button type="button" className="btn btn--small" disabled={!canRun} title={canRun ? `Run every test in ${baseName(file)}` : 'Open a test file first'} onClick={() => file && void runTests(file, null)}>
              Run File
            </button>
            {last ? (
              <button type="button" className="btn btn--small" title={last.command} onClick={() => void runTests(last.path, last.mark)}>
                Run Again
              </button>
            ) : null}
          </>
        )}
        {running ? (
          <span className="muted">Running {running.mark?.name ?? baseName(running.path)}…</span>
        ) : last ? (
          <span className="tests-view__sum" role="status">
            {bad > 0 ? <b className="is-failed">{bad} failed</b> : null}
            {good > 0 ? <b className="is-passed">{good} passed</b> : null}
            {skipped > 0 ? <span className="muted">{skipped} skipped</span> : null}
            <span className="muted">{root ? relativeTo(last.path, root) : last.path}</span>
          </span>
        ) : (
          <span className="muted">Click ▶ beside a test, or run the whole file.</span>
        )}
        {last?.output && !running && !last.error ? (
          <button type="button" className="btn btn--small tests-view__raw" aria-pressed={raw} onClick={() => setRaw(!raw)}>
            {raw ? 'Show Results' : 'Show Output'}
          </button>
        ) : null}
      </div>
      {last && !running && (raw || last.error) ? (
        <>
          {last.error ? <p className="pad error-text">{last.error}</p> : null}
          {last.output ? <pre className="tests-view__output">{last.output}</pre> : null}
        </>
      ) : null}
      {last && !raw && !last.error && last.results.length === 0 && !running ? <p className="pad muted">No tests ran.</p> : null}
      {last && !raw
        ? last.results.slice(0, MAX_ROWS).map((t) => (
            <div key={t.name} className={`tests-view__item is-${t.status}`}>
              <div className="tests-view__row">
                <button
                  type="button"
                  className="tests-view__name"
                  aria-expanded={t.message ? open === t.name : undefined}
                  title={t.line ? `Go to line ${t.line}` : t.name}
                  onClick={() => {
                    setOpen(t.name);
                    go(t);
                  }}
                >
                  <span className="tests-view__mark" aria-label={t.status} />
                  <span className="tests-view__text">{t.name}</span>
                  {t.message && open !== t.name ? <span className="tests-view__why">{short(t)}</span> : null}
                </button>
                {t.line && t.file ? <span className="muted">{`${baseName(t.file)}:${t.line}`}</span> : null}
                {t.ms !== null ? <span className="muted tests-view__ms">{time(t.ms)}</span> : null}
              </div>
              {t.message && open === t.name ? (
                <>
                  <pre className="tests-view__output">{t.message}</pre>
                  {t.status === 'failed' ? (
                    <div className="tests-view__fix">
                      <button type="button" className="btn btn--small" title="Sends this failure to Claude Code" onClick={() => void import('../claudeCode/ask').then((m) => m.fixTest({ ...t, file: t.file ?? last.path }))}>
                        Fix with Claude
                      </button>
                    </div>
                  ) : null}
                </>
              ) : null}
            </div>
          ))
        : null}
      {last && last.results.length > MAX_ROWS ? <p className="pad muted">{last.results.length - MAX_ROWS} more are not shown.</p> : null}
    </div>
  );
}


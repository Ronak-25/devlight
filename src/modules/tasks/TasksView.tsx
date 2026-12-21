import { useCallback, useEffect, useState } from 'react';
import { terminalService } from '../../services/terminal';
import type { RunTask } from '../../types/ipc';
import { toIpcError } from '../../services/ipc';
import { activePath, useEditorStore } from '../editor/editorStore';
import { runTask } from '../terminal/terminalActions';

/** Detected run tasks. Each shows the exact command; nothing runs until "Run" is clicked. */
export function TasksView() {
  const file = useEditorStore((s) => s.panes[s.focused]?.active ?? null);
  const [tasks, setTasks] = useState<RunTask[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setTasks(await terminalService.tasks(activePath()));
      setError(null);
    } catch (e) {
      setTasks([]);
      setError(toIpcError(e).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, file]);

  return (
    <div className="tasks-view">
      <div className="tasks-view__bar">
        <button type="button" className="btn" onClick={() => void load()}>
          Refresh
        </button>
        <span className="muted">
          From package.json, Cargo.toml, go.mod, Makefile, the active file and .devlite/tasks.json. Each runs in a new
          terminal.
        </span>
      </div>
      {error ? <p className="pad error-text">{error}</p> : null}
      {tasks === null ? <p className="pad muted">Looking for tasks…</p> : null}
      {tasks?.length === 0 && !error ? <p className="pad muted">No tasks found for this folder.</p> : null}
      <table className="data-table">
        <tbody>
          {tasks?.map((t) => (
            <tr key={t.id}>
              <td>
                <button type="button" className="btn btn--small" onClick={() => void runTask(t, activePath())}>
                  Run
                </button>
              </td>
              <td>{t.label}</td>
              <td>
                <code>{t.command}</code>
              </td>
              <td className="muted">{t.source}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

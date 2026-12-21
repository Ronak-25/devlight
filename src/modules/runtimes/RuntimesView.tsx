import { useCallback, useEffect, useState } from 'react';
import { terminalService } from '../../services/terminal';
import { toIpcError } from '../../services/ipc';
import type { RuntimeReport } from '../../types/ipc';

/** Installed runtimes. Detection runs when this view opens (never at startup). */
export function RuntimesView() {
  const [report, setReport] = useState<RuntimeReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const detect = useCallback(async (refresh: boolean) => {
    setBusy(true);
    try {
      setReport(await terminalService.runtimes(refresh));
      setError(null);
    } catch (e) {
      setError(toIpcError(e).message);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void detect(false);
  }, [detect]);

  const found = report?.runtimes.filter((r) => r.status === 'found') ?? [];
  const other = report?.runtimes.filter((r) => r.status !== 'found') ?? [];

  return (
    <div className="tasks-view">
      <div className="tasks-view__bar">
        <button type="button" className="btn" disabled={busy} onClick={() => void detect(true)}>
          {busy ? 'Detecting…' : 'Detect again'}
        </button>
        {report ? (
          <span className="muted" title={report.path}>
            {found.length} of {report.runtimes.length} found in {report.elapsedMs} ms ·{' '}
            {report.fromLoginShell ? 'PATH from your login shell' : 'login shell PATH unavailable, using a fallback PATH'}
          </span>
        ) : null}
      </div>
      {error ? <p className="pad error-text">{error}</p> : null}
      {!report && busy ? <p className="pad muted">Detecting runtimes…</p> : null}
      <table className="data-table">
        <tbody>
          {[...found, ...other].map((r) => (
            <tr key={r.id} className={r.status === 'found' ? '' : 'muted'}>
              <td>{r.name}</td>
              <td>
                {r.status === 'found' ? r.version : r.status === 'missing' ? 'Not found' : 'Error'}
              </td>
              <td className="data-table__path" title={r.message ?? r.path ?? ''}>
                {r.status === 'found' ? r.path : r.message}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { toolsService } from '../../services/tools';
import { toIpcError } from '../../services/ipc';
import { askChoice } from '../../stores/dialog';
import { notify, notifyError } from '../../stores/notify';
import type { BusyPort } from '../../types/ipc';

/** Programs that listen on a port. Read when shown and on Refresh; never by itself. */
export function PortsTool() {
  const [ports, setPorts] = useState<BusyPort[] | null>(null);
  const [error, setError] = useState('');
  const [find, setFind] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setPorts(await toolsService.ports());
      setError('');
    } catch (e) {
      setError(toIpcError(e).message);
    }
  }, []);
  useEffect(() => void load(), [load]);

  const stop = async (p: BusyPort): Promise<void> => {
    setBusy(`${p.port}:${p.pid}`);
    try {
      let freed = await toolsService.stopPort(p.port, p.pid, false);
      if (!freed) {
        const answer = await askChoice({
          title: `${p.name} did not stop`,
          message: 'It can be forced to end. What it has not saved is lost.',
          choices: [
            { id: 'cancel', label: 'Leave It' },
            { id: 'force', label: 'Force to Stop', danger: true, primary: true },
          ],
        });
        if (answer !== 'force') return;
        freed = await toolsService.stopPort(p.port, p.pid, true);
      }
      if (freed) notify(`Port ${p.port} is free`);
      else notify(`Port ${p.port} is still in use`, 'error');
    } catch (e) {
      notifyError(`Could not free port ${p.port}`, e);
    } finally {
      setBusy(null);
      void load();
    }
  };

  const words = find.trim().toLowerCase();
  const rows = (ports ?? []).filter((p) => !words || String(p.port).startsWith(words) || `${p.name} ${p.command} ${p.folder ?? ''}`.toLowerCase().includes(words));
  return (
    <div className="tools__pad">
      <div className="tools__bar">
        <input className="input" type="search" placeholder="Port, program or folder" aria-label="Find a port" spellCheck={false} value={find} onChange={(e) => setFind(e.target.value)} />
        <button type="button" className="btn btn--small" onClick={() => void load()}>
          Refresh
        </button>
      </div>
      {error ? <p className="error-text">{error}</p> : null}
      {ports === null && !error ? <p className="muted">Looking…</p> : null}
      {ports && rows.length === 0 ? <p className="muted">{words ? `Nothing uses “${find.trim()}”: it is free.` : 'No program listens on a port.'}</p> : null}
      {rows.length > 0 ? (
        <table className="tools__table">
          <thead>
            <tr>
              <th>Port</th>
              <th>Program</th>
              <th>Folder</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={`${p.port}:${p.pid}`}>
                <td className="tools__port">{p.port}</td>
                <td title={p.command}>
                  {p.name} {p.command !== p.name ? <span className="muted">{p.command.startsWith(`${p.name} `) ? p.command.slice(p.name.length + 1) : p.command}</span> : null}
                </td>
                <td title={p.folder ?? ''}>{p.folder ?? ''}</td>
                <td>
                  {p.system ? (
                    <span className="muted" title={p.name.startsWith('ControlCe') ? 'AirPlay Receiver: turn it off in System Settings → General → AirDrop & Handoff' : 'Part of the system, or DevLite itself'}>
                      {p.name.startsWith('ControlCe') ? 'AirPlay' : 'System'}
                    </span>
                  ) : (
                    <button type="button" className="btn btn--small" aria-label={`Stop ${p.name} on port ${p.port}`} disabled={busy !== null} onClick={() => void stop(p)}>
                      {busy === `${p.port}:${p.pid}` ? 'Stopping…' : 'Stop'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}

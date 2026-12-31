import { Fragment, useCallback, useEffect, useState } from 'react';
import { toolsService } from '../../services/tools';
import { toIpcError } from '../../services/ipc';
import { askChoice } from '../../stores/dialog';
import { notify, notifyError } from '../../stores/notify';
import { copyText } from '../../utils/system';
import { openContextMenu } from '../../components/ContextMenu';
import { markdownService } from '../../services/markdown';
import { terminalService } from '../../services/terminal';
import type { BusyPort, PortShare, PortShares } from '../../types/ipc';
import { newTerminal } from '../terminal/terminalActions';

/** Programs that listen on a port. Read when shown and on Refresh; never by itself. */
export function PortsTool() {
  const [ports, setPorts] = useState<BusyPort[] | null>(null);
  const [error, setError] = useState('');
  const [find, setFind] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [shared, setShared] = useState<PortShares>({ shares: [], canPublish: false });

  const load = useCallback(async () => {
    try {
      const [list, shares] = await Promise.all([toolsService.ports(), toolsService.shares()]);
      setPorts(list);
      setShared(shares);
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

  const share = async (p: BusyPort, open: boolean): Promise<void> => {
    if (open && !shared.canPublish) {
      const install = await askChoice({
        title: 'A public link needs cloudflared',
        message: 'It is Cloudflare’s free tool, and needs no account. Homebrew installs it in a terminal here: brew install cloudflared',
        choices: [
          { id: 'cancel', label: 'Cancel' },
          { id: 'install', label: 'Install in Terminal', primary: true },
        ],
      });
      if (install !== 'install') return;
      const id = await newTerminal();
      if (id !== null) await terminalService.write(id, 'brew install cloudflared\r').catch(() => undefined);
      return;
    }
    if (open) {
      const go = await askChoice({
        title: `Put port ${p.port} on the internet?`,
        message: `Anyone with the link can use ${p.name} as if they sat at this Mac, until you stop sharing. The traffic goes through Cloudflare.`,
        choices: [
          { id: 'cancel', label: 'Cancel' },
          { id: 'go', label: 'Make a Public Link', primary: true },
        ],
      });
      if (go !== 'go') return;
    }
    setBusy(`share:${p.port}`);
    try {
      const made = await toolsService.share(p.port, open);
      copyText(made.url, 'the link');
    } catch (e) {
      notifyError(`Could not share port ${p.port}`, e);
    } finally {
      setBusy(null);
      void load();
    }
  };
  const unshare = async (s: PortShare): Promise<void> => {
    await toolsService.unshare(s.port, s.public).catch((e: unknown) => notifyError('Could not stop sharing', e));
    void load();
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
              <Fragment key={`${p.port}:${p.pid}`}>
              <tr>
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
                    <span className="tools__acts">
                    <button
                      type="button"
                      className="btn btn--small"
                      aria-label={`Share port ${p.port}`}
                      disabled={busy !== null}
                      onClick={(e) => {
                        const r = e.currentTarget.getBoundingClientRect();
                        openContextMenu(r.left, r.bottom + 4, [
                          { heading: `Share port ${p.port}` },
                          { label: 'On This Network', hint: 'phones, colleagues', run: () => void share(p, false) },
                          { label: 'Public Link…', hint: 'anyone with it', run: () => void share(p, true) },
                        ]);
                      }}
                    >
                      {busy === `share:${p.port}` ? 'Sharing…' : 'Share'}
                    </button>
                    <button type="button" className="btn btn--small" aria-label={`Stop ${p.name} on port ${p.port}`} disabled={busy !== null} onClick={() => void stop(p)}>
                      {busy === `${p.port}:${p.pid}` ? 'Stopping…' : 'Stop'}
                    </button>
                    </span>
                  )}
                </td>
              </tr>
              {shared.shares
                .filter((s) => s.port === p.port)
                .map((s) => (
                  <tr key={String(s.public)} className="tools__share">
                    <td />
                    <td colSpan={2}>
                      <span className={`tools__pill ${s.public ? 'is-empty' : 'is-set'}`}>{s.public ? 'Public' : 'This network'}</span>
                      <button type="button" className="link" title="Open in the browser" onClick={() => void markdownService.openExternal(s.url).catch((e: unknown) => notifyError('Could not open the browser', e))}>
                        {s.url}
                      </button>
                    </td>
                    <td>
                      <span className="tools__acts">
                        <button type="button" className="btn btn--small" aria-label={`Copy the link ${s.url}`} onClick={() => copyText(s.url, 'the link')}>
                          Copy
                        </button>
                        <button type="button" className="btn btn--small" aria-label={`Stop sharing ${s.url}`} onClick={() => void unshare(s)}>
                          End
                        </button>
                      </span>
                    </td>
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { resourcesService } from '../../services/resources';
import { lspService } from '../../services/lsp';
import { toIpcError } from '../../services/ipc';
import { notify } from '../../stores/notify';
import type { ResourceEntry, ResourceReport } from '../../types/ipc';
import { docs, views } from '../editor/registry';
import { closeTerminal } from '../terminal/terminalActions';
import { useTerminalStore } from '../terminal/terminalStore';
import { useDbStore } from '../database/dbStore';
import { formatBytes, formatCpu, idleOf, withLabels, type WindowStats } from './resourceModel';

const INTERVAL_MS = 2000;

function windowStats(): WindowStats {
  let textChars = 0;
  for (const rec of docs.values()) textChars += rec.latest.doc.length;
  return { documents: docs.size, editorViews: views.size, textChars };
}

async function stop(e: ResourceEntry): Promise<void> {
  if (e.id === null) return;
  try {
    if (e.kind === 'terminal') await closeTerminal(e.id);
    else if (e.kind === 'languageServer') await lspService.stop(e.id);
    else if (e.kind === 'database') await (await import('../database/dbActions')).disconnect(e.id);
  } catch (err) {
    notify(`Could not stop ${e.label}: ${toIpcError(err).message}`, 'error');
  }
}

const KIND_TITLE: Record<ResourceEntry['kind'], string> = {
  app: 'App',
  webView: 'Window',
  terminal: 'Terminal',
  languageServer: 'Language server',
  database: 'Database',
  other: 'Other',
};

/**
 * Resources panel (lazy). Samples every 2 s only while it is shown and the window is visible;
 * nothing is measured otherwise.
 */
export function ResourcesView() {
  const [report, setReport] = useState<ResourceReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [stats, setStats] = useState<WindowStats>(windowStats);
  const terminals = useTerminalStore((s) => s.tabs);
  const connections = useDbStore((s) => s.connections);
  const inFlight = useRef(false);

  const sample = useCallback(async () => {
    if (inFlight.current || document.hidden) return;
    inFlight.current = true;
    try {
      setReport(await resourcesService.snapshot());
      setStats(windowStats());
      setError(null);
    } catch (e) {
      setError(toIpcError(e).message);
    } finally {
      inFlight.current = false;
    }
  }, []);

  useEffect(() => {
    void sample();
    const timer = window.setInterval(() => void sample(), INTERVAL_MS);
    const onVisible = (): void => {
      if (!document.hidden) void sample();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [sample]);

  const entries = report
    ? withLabels(report.entries, {
        terminals: new Map(terminals.map((t) => [t.id, t.title])),
        databases: new Map(connections.map((c) => [c.id, c.name])),
      })
    : [];
  const idleServers = idleOf(report, 'languageServer');
  const idleTerminals = idleOf(report, 'terminal');

  const stopMany = async (list: ResourceEntry[]): Promise<void> => {
    for (const e of list) await stop(e);
    void sample();
  };

  return (
    <div className="resources">
      <div className="resources__toolbar">
        {report ? (
          <span>
            Total <strong>{formatBytes(report.totalFootprintBytes)}</strong> · CPU {formatCpu(report.totalCpuPercent)}
          </span>
        ) : (
          <span className="muted">Measuring…</span>
        )}
        <span className="muted">
          {stats.documents} open file{stats.documents === 1 ? '' : 's'} ({stats.textChars.toLocaleString()} characters), {stats.editorViews} editor view
          {stats.editorViews === 1 ? '' : 's'}
        </span>
        <span className="scm__spacer" />
        <button type="button" className="btn btn--small" disabled={idleServers.length === 0} onClick={() => void stopMany(idleServers)}>
          Stop idle language servers{idleServers.length ? ` (${idleServers.length})` : ''}
        </button>
        <button type="button" className="btn btn--small" disabled={idleTerminals.length === 0} onClick={() => void stopMany(idleTerminals)}>
          Close idle terminals{idleTerminals.length ? ` (${idleTerminals.length})` : ''}
        </button>
      </div>
      {error ? <p className="pad error-text">{error}</p> : null}
      {report && !report.supported ? <p className="pad muted">Process figures are not available on this platform (macOS, Windows and Linux are supported).</p> : null}
      {report && report.supported && !report.webviewAttributed ? (
        <p className="pad muted">WebKit processes could not be attributed on this macOS version; the window&apos;s memory is not included.</p>
      ) : null}
      <table className="resources__table">
        <thead>
          <tr>
            <th>Resource</th>
            <th>Kind</th>
            <th className="num">Memory</th>
            <th className="num">CPU</th>
            <th className="num">Processes</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {entries.map((e, i) => {
            const key = `${e.kind}:${e.id ?? e.label}:${i}`;
            const expanded = open.has(key);
            return [
              <tr key={key} className={e.idle ? 'is-idle' : ''}>
                <td>
                  {e.processes.length > 1 ? (
                    <button
                      type="button"
                      className="icon-btn resources__twisty"
                      aria-expanded={expanded}
                      onClick={() =>
                        setOpen((s) => {
                          const n = new Set(s);
                          if (n.has(key)) n.delete(key);
                          else n.add(key);
                          return n;
                        })
                      }
                    >
                      {expanded ? '▾' : '▸'}
                    </button>
                  ) : (
                    <span className="resources__twisty" />
                  )}
                  <span title={e.detail}>{e.label}</span>
                  <span className="muted resources__detail">{e.detail}</span>
                  {e.idle ? <span className="db__badge">idle</span> : null}
                </td>
                <td className="muted">{KIND_TITLE[e.kind]}</td>
                <td className="num">{e.processes.length ? formatBytes(e.footprintBytes) : '—'}</td>
                <td className="num">{e.processes.length ? formatCpu(e.cpuPercent) : '—'}</td>
                <td className="num">{e.processes.length || '—'}</td>
                <td className="num">
                  {e.id !== null && (e.kind === 'terminal' || e.kind === 'languageServer' || e.kind === 'database') ? (
                    <button type="button" className="btn btn--small" onClick={() => void stop(e).then(sample)}>
                      {e.kind === 'database' ? 'Disconnect' : e.kind === 'terminal' ? 'Close' : 'Stop'}
                    </button>
                  ) : null}
                </td>
              </tr>,
              ...(expanded
                ? e.processes.map((p) => (
                    <tr key={`${key}:${p.pid}`} className="resources__proc">
                      <td>
                        <span className="resources__twisty" />
                        {p.name} <span className="muted">pid {p.pid}</span>
                      </td>
                      <td />
                      <td className="num">{formatBytes(p.footprintBytes)}</td>
                      <td className="num">{formatCpu(p.cpuPercent)}</td>
                      <td />
                      <td />
                    </tr>
                  ))
                : []),
            ];
          })}
        </tbody>
      </table>
      {report ? (
        <p className="pad muted resources__note">
          Memory is each process&apos;s physical footprint (Activity Monitor&apos;s “Memory”). Sampled every 2 s while this panel is open (last sample took {report.sampleMs} ms).
        </p>
      ) : null}
    </div>
  );
}

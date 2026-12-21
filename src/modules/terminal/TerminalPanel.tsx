import { closeTerminal, newTerminal } from './terminalActions';
import { setActiveTerminal, useTerminalStore } from './terminalStore';
import { TerminalView } from './TerminalView';

export function TerminalPanel() {
  const tabs = useTerminalStore((s) => s.tabs);
  const active = useTerminalStore((s) => s.active);

  if (tabs.length === 0) {
    return (
      <div className="pad muted">
        <button type="button" className="btn" onClick={() => void newTerminal()}>
          New Terminal
        </button>{' '}
        <span>Opens your login shell in the workspace folder (⌃`).</span>
      </div>
    );
  }

  return (
    <div className="terminal-panel">
      <div className="terminal-panel__view">{active !== null ? <TerminalView key={active} id={active} /> : null}</div>
      <ul className="terminal-panel__tabs" role="tablist" aria-label="Terminals">
        {tabs.map((t) => (
          <li key={t.id} className={t.id === active ? 'is-active' : ''}>
            <button
              type="button"
              role="tab"
              aria-selected={t.id === active}
              className="terminal-panel__tab"
              onClick={() => setActiveTerminal(t.id)}
              title={t.exitCode !== undefined ? 'Exited' : t.title}
            >
              <span className={t.exitCode !== undefined ? 'muted' : ''}>{t.title}</span>
            </button>
            <button
              type="button"
              className="terminal-panel__close"
              aria-label={`Close ${t.title}`}
              title="Close terminal"
              onClick={() => void closeTerminal(t.id)}
            >
              ×
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

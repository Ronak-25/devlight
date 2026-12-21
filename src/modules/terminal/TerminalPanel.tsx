import { closeTerminal, newTerminal } from './terminalActions';
import { setActiveTerminal, useTerminalStore } from './terminalStore';
import { TerminalView } from './TerminalView';

/**
 * Terminal panel, laid out like VS Code: the active terminal fills the panel; with two or more
 * terminals a list on the right switches and kills them. New / Kill also sit in the panel header.
 */
/** "Terminal 14" → "Terminal": the list shows names without their running number. */
function displayName(title: string): string {
  return title.replace(/\s+\d+$/, '') || title;
}

export function TerminalPanel() {
  const tabs = useTerminalStore((s) => s.tabs);
  const active = useTerminalStore((s) => s.active);

  if (tabs.length === 0) {
    return (
      <div className="terminal-empty">
        <span className="terminal-empty__icon" aria-hidden="true" />
        <p className="terminal-empty__title">No terminal open</p>
        <p className="terminal-empty__hint">Opens your login shell in the workspace folder.</p>
        <button type="button" className="btn btn--primary" onClick={() => void newTerminal()}>
          New Terminal
        </button>
        <p className="terminal-empty__keys" aria-hidden="true">
          <kbd>⌃</kbd>
          <kbd>`</kbd>
        </p>
      </div>
    );
  }

  return (
    <div className={`terminal-panel ${tabs.length > 1 ? 'has-list' : ''}`}>
      <div className="terminal-panel__view">{active !== null ? <TerminalView key={active} id={active} /> : null}</div>
      {tabs.length > 1 ? (
        <ul className="terminal-panel__tabs" role="tablist" aria-label="Terminals">
          {tabs.map((t) => {
            const exited = t.exitCode !== undefined;
            return (
              <li key={t.id} className={`${t.id === active ? 'is-active' : ''} ${exited ? 'is-exited' : ''}`}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={t.id === active}
                  className="terminal-panel__tab"
                  onClick={() => setActiveTerminal(t.id)}
                  aria-label={t.title}
                  title={exited ? 'Terminal (exited)' : 'Terminal'}
                >
                  <span className="terminal-panel__icon" aria-hidden="true" />
                  {/* Shown without its number; the full label stays for screen readers. */}
                  <span className="terminal-panel__name">{displayName(t.title)}</span>
                  {exited ? <span className="terminal-panel__state">exited</span> : null}
                </button>
                <button
                  type="button"
                  className="terminal-panel__close"
                  aria-label={`Close ${t.title}`}
                  title="Kill Terminal"
                  onClick={() => void closeTerminal(t.id)}
                />
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

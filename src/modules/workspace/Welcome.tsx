import { useEffect } from 'react';
import { useWorkspaceStore } from '../../stores/workspace';
import { formatRelativeTime } from '../../utils/time';

const SHORTCUTS: ReadonlyArray<readonly [string[], string]> = [
  [['⌘', 'O'], 'Open folder'],
  [['⌘', 'P'], 'Go to file'],
  [['⇧', '⌘', 'F'], 'Search in files'],
  [['⌃', '`'], 'Terminal'],
  [['⌘', 'B'], 'Toggle sidebar'],
  [['⌘', 'J'], 'Toggle panel'],
];

export function Welcome() {
  const recent = useWorkspaceStore((s) => s.recent);
  const busy = useWorkspaceStore((s) => s.busy);
  const loadRecent = useWorkspaceStore((s) => s.loadRecent);
  const pick = useWorkspaceStore((s) => s.pick);
  const openRecent = useWorkspaceStore((s) => s.openRecent);
  const removeRecent = useWorkspaceStore((s) => s.removeRecent);

  useEffect(() => {
    void loadRecent();
  }, [loadRecent]);

  return (
    <div className="welcome">
      <h1 className="welcome__title">DevLite</h1>
      <p className="welcome__tagline">A fast, lightweight code editor.</p>
      <button type="button" className="btn btn--primary" onClick={() => void pick()} disabled={busy}>
        Open Folder…
      </button>
      <section className="welcome__recent" aria-label="Recent projects">
        <h2>Recent</h2>
        {recent.length === 0 ? (
          <p className="muted">Projects you open are listed here.</p>
        ) : (
          <ul>
            {recent.map((p) => (
              <li key={p.id}>
                <button type="button" className="link" onClick={() => void openRecent(p.id)} disabled={busy}>
                  {p.name}
                </button>
                <span className="muted path" title={p.path}>
                  {p.path}
                </span>
                <span className="muted">{formatRelativeTime(p.lastOpened, Date.now())}</span>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Remove ${p.name} from recent projects`}
                  onClick={() => void removeRecent(p.id)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {/* Keyboard reference only (the shortcuts are registered in App.tsx). */}
      <dl className="welcome__keys" aria-label="Keyboard shortcuts">
        {SHORTCUTS.map(([keys, label]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              {keys.map((k) => (
                <kbd key={k}>{k}</kbd>
              ))}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

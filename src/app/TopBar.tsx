import { useLayoutStore, type PanelId } from '../stores/layout';
import { useWorkspaceStore } from '../stores/workspace';
import { updateSettings, useSettingsStore } from '../modules/settings/settingsStore';

const TOGGLES: ReadonlyArray<readonly [PanelId, string, string]> = [
  ['explorer', 'Sidebar', '⌘B'],
  ['bottom', 'Panel', '⌘J'],
  ['right', 'Side', '⌘⌥B'],
];

export function TopBar() {
  const workspace = useWorkspaceStore((s) => s.current);
  const busy = useWorkspaceStore((s) => s.busy);
  const pick = useWorkspaceStore((s) => s.pick);
  const close = useWorkspaceStore((s) => s.close);
  const visible = useLayoutStore((s) => s.visible);
  const toggle = useLayoutStore((s) => s.toggle);
  const theme = useSettingsStore((s) => s.theme);

  return (
    <header className="topbar" data-tauri-drag-region>
      <div className="topbar__left" data-tauri-drag-region>
        <span className="topbar__workspace" title={workspace?.root} data-tauri-drag-region>
          {workspace ? workspace.name : 'No folder open'}
        </span>
      </div>
      <div className="topbar__right">
        <button type="button" className="btn" onClick={() => void pick()} disabled={busy} title="Open Folder (⌘O)">
          Open…
        </button>
        {workspace ? (
          <button type="button" className="btn topbar__close-folder" onClick={() => void close()} disabled={busy} title="Close Folder">
            Close Folder
          </button>
        ) : null}
        {TOGGLES.map(([id, label, hint]) => (
          <button
            key={id}
            type="button"
            className={`btn btn--toggle ${visible[id] ? 'is-on' : ''}`}
            aria-pressed={visible[id]}
            onClick={() => toggle(id)}
            title={`Toggle ${label} (${hint})`}
          >
            {label}
          </button>
        ))}
        <button
          type="button"
          className="btn"
          title="Toggle light/dark theme"
          onClick={() => updateSettings({ theme: theme === 'dark' ? 'light' : 'dark' })}
        >
          {theme === 'dark' ? 'Light' : 'Dark'}
        </button>
      </div>
    </header>
  );
}

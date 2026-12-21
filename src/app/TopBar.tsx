import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { runningInTauri } from '../services/ipc';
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
  const fullscreen = useFullscreen();

  return (
    <header className={`topbar ${fullscreen ? 'is-fullscreen' : ''}`} data-tauri-drag-region>
      <div className="topbar__left" data-tauri-drag-region>
        {/* One chip for the project: the name opens another folder, × closes this one. */}
        <div className={`topbar__project ${workspace ? '' : 'is-empty'}`}>
          <button
            type="button"
            className="topbar__project-open"
            onClick={() => void pick()}
            disabled={busy}
            title={workspace ? `${workspace.root}\nOpen Folder… (⌘O)` : 'Open Folder… (⌘O)'}
            aria-label={workspace ? `${workspace.name}, Open Folder` : 'Open Folder'}
          >
            <span className="topbar__project-name">{workspace ? workspace.name : 'Open Folder…'}</span>
          </button>
          {workspace ? (
            <button
              type="button"
              className="topbar__project-close"
              onClick={() => void close()}
              disabled={busy}
              title="Close Folder"
              aria-label="Close Folder"
            />
          ) : null}
        </div>
      </div>
      <div className="topbar__right">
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

/** Whether the window is in full screen (macOS hides the window buttons there). */
function useFullscreen(): boolean {
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    if (!runningInTauri()) return;
    const win = getCurrentWindow();
    let alive = true;
    const update = (): void => {
      void win.isFullscreen().then((f) => alive && setFullscreen(f), () => undefined);
    };
    update();
    // Entering or leaving full screen resizes the window.
    const unlisten = win.onResized(update);
    return () => {
      alive = false;
      void unlisten.then((fn) => fn());
    };
  }, []);
  return fullscreen;
}

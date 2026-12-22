import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { runningInTauri } from '../services/ipc';
import { openContextMenu, type MenuItem } from '../components/ContextMenu';
import { useLayoutStore, type PanelId } from '../stores/layout';
import { useWorkspaceStore } from '../stores/workspace';
import { updateSettings, useSettingsStore } from '../modules/settings/settingsStore';
import { setApiEnabled, useUiStore } from '../stores/ui';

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
  const apiEnabled = useUiStore((s) => s.apiEnabled);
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
          <button
            type="button"
            className="topbar__project-menu"
            onClick={(e) => openProjectMenu(e.currentTarget)}
            disabled={busy}
            title="Open Folder, Clone Git Repository, Recent Projects"
            aria-label="Project menu"
            aria-haspopup="menu"
          />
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
          role="switch"
          className={`btn topbar__api ${apiEnabled ? 'is-on' : ''}`}
          aria-checked={apiEnabled}
          title={apiEnabled ? 'POSTMAN (API testing) is on. Click to turn it off and free its memory.' : 'POSTMAN (API testing) is off. Click to turn it on.'}
          onClick={() => setApiEnabled(!apiEnabled)}
        >
          POSTMAN
          <span className="topbar__switch" aria-hidden="true" />
        </button>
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

/** Folder shown beside a recent project: its parent, with the home folder as ~. */
function parentLabel(path: string): string {
  const parent = path.slice(0, path.lastIndexOf('/')) || '/';
  return parent.replace(/^\/Users\/[^/]+/, '~').replace(/^\/home\/[^/]+/, '~');
}

/** The project chip's ▾ menu: Open Folder…, Clone Git Repository…, Recent Projects. */
function openProjectMenu(anchor: HTMLElement): void {
  const store = useWorkspaceStore.getState();
  const show = (): void => {
    const { recent, current } = useWorkspaceStore.getState();
    const others = recent.filter((p) => p.path !== current?.root).slice(0, 8);
    const items: MenuItem[] = [
      { label: 'Open Folder…', hint: '⌘O', run: () => void store.pick() },
      { label: 'Clone Git Repository…', run: () => void store.cloneRepository() },
      'separator',
      { heading: 'Recent Projects' },
      ...(others.length > 0
        ? others.map<MenuItem>((p) => ({
            label: p.name,
            hint: parentLabel(p.path),
            title: p.path,
            run: () => void store.openRecent(p.id),
          }))
        : [{ label: 'No recent projects', disabled: true, run: () => undefined }]),
    ];
    const r = anchor.closest('.topbar__project')?.getBoundingClientRect() ?? anchor.getBoundingClientRect();
    openContextMenu(r.left, r.bottom + 4, items);
  };
  // Show at once with what is known, then refresh the recent list in the background.
  show();
  void store.loadRecent();
}

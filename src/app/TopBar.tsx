import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { runningInTauri } from '../services/ipc';
import { useLayoutStore, type PanelId } from '../stores/layout';
import { ProjectTabs } from './ProjectTabs';
import { updateSettings, useSettingsStore } from '../modules/settings/settingsStore';
import { setApiEnabled, useUiStore } from '../stores/ui';
import { toggleClaudeChat } from '../modules/ai/aiActions';

const TOGGLES: ReadonlyArray<readonly [PanelId, string, string]> = [
  // The bottom panel has no button: ⌃` opens it, or drag up the divider under the editor.
  // The right panel has none either: ⌘⌥B or "Preview to the Side" opens it.
  ['explorer', 'Sidebar', '⌘B'],
];

export function TopBar() {
  const visible = useLayoutStore((s) => s.visible);
  const toggle = useLayoutStore((s) => s.toggle);
  const theme = useSettingsStore((s) => s.theme);
  const apiEnabled = useUiStore((s) => s.apiEnabled);
  const claudeOpen = useLayoutStore((s) => s.visible.right && s.rightView === 'claude');
  const codeOpen = useLayoutStore((s) => s.visible.right && s.rightView === 'code');
  const fullscreen = useFullscreen();

  return (
    <header className={`topbar ${fullscreen ? 'is-fullscreen' : ''}`} data-tauri-drag-region>
      <div className="topbar__left" data-tauri-drag-region>
        <ProjectTabs />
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
          className={`btn btn--toggle topbar__claude ${claudeOpen ? 'is-on' : ''}`}
          aria-pressed={claudeOpen}
          title="Claude: chat about your code and let it edit (⌘L)"
          onClick={toggleClaudeChat}
        >
          Claude
        </button>
        <button
          type="button"
          className={`btn btn--toggle topbar__claude topbar__code ${codeOpen ? 'is-on' : ''}`}
          aria-pressed={codeOpen}
          title="Claude Code: works on this project from your Mac, with your past chats"
          onClick={() => useLayoutStore.getState().toggleRight('code')}
        >
          Claude Code
        </button>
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
          className="btn topbar__theme"
          title="Toggle light/dark theme"
          aria-label={theme === 'dark' ? 'Switch to Light Theme' : 'Switch to Dark Theme'}
          onClick={() => updateSettings({ theme: theme === 'dark' ? 'light' : 'dark' })}
        />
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

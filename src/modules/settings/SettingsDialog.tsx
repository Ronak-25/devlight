import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useUiStore } from '../../stores/ui';
import { closeSettings } from './openSettings';
import { FONT_SIZE_RANGE, stepZoom, updateSettings, ZOOMS, useSettingsStore, type AutoSave, type EditorSettings } from './settingsStore';
import { ShortcutsPage } from './ShortcutsPage';

/** ⌘, : every choice in one place. Each is kept the moment it is made. */
export default function SettingsDialog() {
  const s = useSettingsStore();
  const page = useUiStore((u) => u.settingsPage);
  const box = useRef<HTMLDivElement>(null);
  const [from] = useState(() => document.activeElement);

  useEffect(() => {
    box.current?.focus();
    return () => {
      if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true });
    };
  }, [from]);

  const flag = (key: 'wordWrap' | 'formatOnSave' | 'lineAuthor' | 'pathBar' | 'stickyScroll' | 'suggestCommands' | 'notifications' | 'checkUpdates', label: string, hint: string) => (
    <Row label={label} hint={hint}>
      <button
        type="button"
        role="switch"
        className={`switch ${s[key] ? 'is-on' : ''}`}
        aria-checked={s[key]}
        aria-label={label}
        onClick={() => updateSettings({ [key]: !s[key] })}
      />
    </Row>
  );
  const size = (by: number): void => updateSettings({ fontSize: s.fontSize + by });

  return (
    <div className="modal-backdrop" onMouseDown={closeSettings}>
      <div
        ref={box}
        className="modal settings"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key !== 'Escape') return;
          e.stopPropagation();
          closeSettings();
        }}
      >
        <header className="settings__head">
          <h2 className="modal__title">Settings</h2>
          <div className="segments settings__pages" role="tablist" aria-label="Settings pages">
            {([['general', 'General'], ['shortcuts', 'Keyboard Shortcuts']] as const).map(([id, name]) => (
              <button key={id} type="button" role="tab" aria-selected={page === id} className={page === id ? 'is-on' : ''} onClick={() => useUiStore.setState({ settingsPage: id })}>
                {name}
              </button>
            ))}
          </div>
          <button type="button" className="popup__close" aria-label="Close settings" title="Close (Esc)" onClick={closeSettings} />
        </header>
        {page === 'shortcuts' ? <ShortcutsPage /> : (
        <div className="settings__body">
          <h3>Appearance</h3>
          <Row label="Theme" hint={s.followSystem ? `Now ${s.theme}, like your Mac` : undefined}>
            <Segments<'dark' | 'light' | 'system'>
              label="Theme"
              value={s.followSystem ? 'system' : s.theme}
              options={[['light', 'Light'], ['dark', 'Dark'], ['system', 'Follow Mac']]}
              onPick={(v) => updateSettings(v === 'system' ? { followSystem: true } : { theme: v })}
            />
          </Row>
          <Row label="Zoom" hint="The whole window: sidebar, editor, terminal and menus">
            <div className="stepper" role="group" aria-label="Zoom">
              <button type="button" aria-label="Zoom out" title="Zoom out (⌘-)" disabled={s.zoom === ZOOMS[0]} onClick={() => stepZoom(-1)}>
                −
              </button>
              <output>{s.zoom}%</output>
              <button type="button" aria-label="Zoom in" title="Zoom in (⌘=)" disabled={s.zoom === ZOOMS[ZOOMS.length - 1]} onClick={() => stepZoom(1)}>
                +
              </button>
            </div>
          </Row>
          <Row label="Text size" hint="In the editor and the terminal">
            <div className="stepper" role="group" aria-label="Text size">
              <button type="button" aria-label="Smaller text" title="Smaller" disabled={s.fontSize <= FONT_SIZE_RANGE[0]} onClick={() => size(-1)}>
                −
              </button>
              <output>{s.fontSize}</output>
              <button type="button" aria-label="Larger text" title="Larger" disabled={s.fontSize >= FONT_SIZE_RANGE[1]} onClick={() => size(1)}>
                +
              </button>
            </div>
          </Row>

          <h3>Editor</h3>
          {flag('wordWrap', 'Wrap long lines', 'Also with ⌥Z')}
          {flag('pathBar', 'Path bar', 'Folders, file and function above the code')}
          {flag('stickyScroll', 'Keep the function name in view', 'At the top of the editor while you scroll through it')}
          {flag('lineAuthor', 'Author of the current line', 'Who last changed it, and when')}
          <Row label="Changes of a file" hint="How a diff is laid out">
            <Segments<EditorSettings['diffLayout']>
              label="Changes of a file"
              value={s.diffLayout}
              options={[['split', 'Side by side'], ['unified', 'One column']]}
              onPick={(diffLayout) => updateSettings({ diffLayout })}
            />
          </Row>

          <h3>Saving</h3>
          <Row label="Save by itself" hint={AUTO_SAVE[s.autoSave]}>
            <Segments<AutoSave>
              label="Save by itself"
              value={s.autoSave}
              options={[['off', 'Off'], ['afterDelay', 'After typing'], ['onFocusChange', 'On leaving']]}
              onPick={(autoSave) => updateSettings({ autoSave })}
            />
          </Row>
          {flag('formatOnSave', 'Format on save', 'When you press ⌘S, not when a file saves by itself')}

          <h3>Terminal</h3>
          {flag('suggestCommands', 'Suggest commands', 'From your history, this project and everyday use. For zsh, in new terminals')}

          <h3>Notifications</h3>
          {flag('notifications', 'Tell me when work ends', 'When Claude Code, tests or a command finish while you are somewhere else')}

          <h3>Updates</h3>
          {flag('checkUpdates', 'Tell me about new versions', 'Asks GitHub every few hours while you use DevLite')}
        </div>
        )}
      </div>
    </div>
  );
}

const AUTO_SAVE: Record<AutoSave, string> = {
  off: 'Files are saved with ⌘S',
  afterDelay: 'A moment after you stop typing',
  onFocusChange: 'When you switch to another app',
};

function Row({ label, hint, children }: { label: string; hint?: string | undefined; children: ReactNode }) {
  return (
    <div className="settings__row">
      <div>
        <div className="settings__label">{label}</div>
        {hint ? <div className="settings__hint">{hint}</div> : null}
      </div>
      {children}
    </div>
  );
}

function Segments<T extends string>({
  label,
  value,
  options,
  onPick,
}: {
  label: string;
  value: T;
  options: ReadonlyArray<readonly [T, string]>;
  onPick: (value: T) => void;
}) {
  return (
    <div className="segments" role="group" aria-label={label}>
      {options.map(([id, name]) => (
        <button key={id} type="button" className={id === value ? 'is-on' : ''} aria-pressed={id === value} onClick={() => onPick(id)}>
          {name}
        </button>
      ))}
    </div>
  );
}

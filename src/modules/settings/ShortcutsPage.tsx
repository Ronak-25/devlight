import { useEffect, useRef, useState } from 'react';
import { isMacPlatform } from '../../utils/shortcuts';
import { current, mayChange, refusal, setChoosing, shortcutOf } from './customKeys';
import { updateSettings, useSettingsStore } from './settingsStore';
import { findShortcuts, keysOf } from './shortcutList';

/** The Keyboard Shortcuts page of Settings: look a shortcut up by name or by key, or change it. */
export function ShortcutsPage() {
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const mac = isMacPlatform();
  const keys = useSettingsStore((s) => s.keys);
  /** The one waiting for its new key (by its name and usual key), and why the last try did not do. */
  const [picking, setPicking] = useState<{ what: string; usual: string; why: string } | null>(null);
  const groups = findShortcuts(query, mac, (k) => current(k, keys));
  useEffect(() => input.current?.focus(), []);

  const change = (usual: string, next: string): void => {
    const rest = { ...keys };
    delete rest[usual];
    updateSettings({ keys: next === usual ? rest : { ...rest, [usual]: next } });
  };

  useEffect(() => {
    if (!picking) return;
    setChoosing(true);
    const onKey = (e: KeyboardEvent): void => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setPicking(null);
        return;
      }
      const next = shortcutOf(e, mac);
      if (!next) return;
      const why = refusal(picking.usual, next, keys, mac);
      if (why) {
        setPicking({ ...picking, why });
        return;
      }
      change(picking.usual, next);
      setPicking(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      setChoosing(false);
      window.removeEventListener('keydown', onKey, true);
    };
  });

  const changed = Object.keys(keys).filter(mayChange).length;
  return (
    <>
      <div className="settings__find">
        <input
          ref={input}
          className="input"
          type="search"
          placeholder={mac ? 'Search by name or key, such as “tab” or “⌘P”' : 'Search by name or key, such as “tab” or “Ctrl P”'}
          aria-label="Search shortcuts"
          spellCheck={false}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // Esc empties the box first, then closes the window.
            if (e.key !== 'Escape' || !query) return;
            e.stopPropagation();
            e.preventDefault();
            setQuery('');
          }}
        />
        <p className="settings__hint">
          Click a key to change it.
          {changed > 0 ? (
            <button type="button" className="link" onClick={() => updateSettings({ keys: {} })}>
              Reset all ({changed})
            </button>
          ) : null}
        </p>
      </div>
      <div className="settings__body">
        {groups.length === 0 ? <p className="settings__none">No shortcut for “{query.trim()}”</p> : null}
        {groups.map(([group, list]) => (
          <section key={group}>
            <h3>{group}</h3>
            {list.map(([what, ...all]) => (
              <div key={what} className="settings__row settings__row--keys">
                <div>
                  <div className="settings__label">{what}</div>
                  {picking?.what === what && picking.why ? (
                    <div className="settings__hint error-text" role="alert">
                      {picking.why}
                    </div>
                  ) : null}
                </div>
                <div className="settings__keys">
                  {all.map((usual) => {
                    const now = current(usual, keys);
                    const caps = keysOf(now, mac).map((k, i) => <kbd key={i}>{k}</kbd>);
                    if (!mayChange(usual)) return <span key={usual}>{caps}</span>;
                    const mine = picking?.what === what && picking.usual === usual;
                    return (
                      <span key={usual}>
                        {now !== usual ? (
                          <button type="button" className="link" title={`Back to ${keysOf(usual, mac).join(' ')}`} aria-label={`Reset ${what}`} disabled={refusal(usual, usual, keys, mac) !== null} onClick={() => change(usual, usual)}>
                            Reset
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className={`settings__key ${mine ? 'is-on' : ''}`}
                          aria-label={mine ? 'Press the new keys, or Esc' : `Change ${what}: ${keysOf(now, mac).join(' ')}`}
                          onClick={() => setPicking(mine ? null : { what, usual, why: '' })}
                          onBlur={() => setPicking((p) => (p?.what === what && p.usual === usual ? null : p))}
                        >
                          {mine ? 'Press the new keys…' : caps}
                        </button>
                      </span>
                    );
                  })}
                </div>
              </div>
            ))}
          </section>
        ))}
      </div>
    </>
  );
}

import { useEffect, useRef, useState } from 'react';
import { isMacPlatform } from '../../utils/shortcuts';
import { findShortcuts, keysOf } from './shortcutList';

/** The Keyboard Shortcuts page of Settings: every shortcut, to look up by name or by key. */
export function ShortcutsPage() {
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const mac = isMacPlatform();
  const groups = findShortcuts(query, mac);
  useEffect(() => input.current?.focus(), []);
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
      </div>
      <div className="settings__body">
        {groups.length === 0 ? <p className="settings__none">No shortcut for “{query.trim()}”</p> : null}
        {groups.map(([group, list]) => (
          <section key={group}>
            <h3>{group}</h3>
            {list.map(([what, ...all]) => (
              <div key={what} className="settings__row settings__row--keys">
                <div className="settings__label">{what}</div>
                <div className="settings__keys">
                  {all.map((keys) => (
                    <span key={keys}>
                      {keysOf(keys, mac).map((k, i) => (
                        <kbd key={i}>{k}</kbd>
                      ))}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </section>
        ))}
      </div>
    </>
  );
}

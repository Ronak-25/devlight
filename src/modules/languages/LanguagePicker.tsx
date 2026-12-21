import { useMemo, useState, type KeyboardEvent } from 'react';
import { setLanguagePicker } from '../../stores/ui';
import { setDocLanguage } from '../editor/editorApi';
import { activePath, useEditorStore } from '../editor/editorStore';
import { LANGUAGES } from './registry';

/** "Change Language Mode" for the focused document. */
export function LanguagePicker() {
  const current = useEditorStore((s) => {
    const p = s.panes[s.focused]?.active;
    return p ? s.meta[p]?.languageId : undefined;
  });
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = [...LANGUAGES].sort((a, b) => a.name.localeCompare(b.name));
    return q
      ? sorted.filter((l) => l.name.toLowerCase().includes(q) || l.id.includes(q) || l.extensions?.some((e) => e.includes(q)))
      : sorted;
  }, [query]);

  const choose = (id: string | undefined): void => {
    const path = activePath();
    setLanguagePicker(false);
    if (path && id) void setDocLanguage(path, id);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'ArrowDown') setIndex((i) => Math.min(items.length - 1, i + 1));
    else if (e.key === 'ArrowUp') setIndex((i) => Math.max(0, i - 1));
    else if (e.key === 'Enter') choose(items[index]?.id);
    else if (e.key === 'Escape') setLanguagePicker(false);
    else return;
    e.preventDefault();
  };

  return (
    <div className="modal-backdrop modal-backdrop--top" onMouseDown={() => setLanguagePicker(false)}>
      <div className="quick-open" role="dialog" aria-label="Select language mode" onMouseDown={(e) => e.stopPropagation()}>
        <input
          className="input"
          autoFocus
          placeholder="Select language mode"
          value={query}
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={onKeyDown}
          aria-label="Language"
        />
        <ul className="quick-open__list" role="listbox">
          {items.map((l, i) => (
            <li
              key={l.id}
              role="option"
              aria-selected={i === index}
              className={i === index ? 'is-selected' : ''}
              onMouseMove={() => setIndex(i)}
              onClick={() => choose(l.id)}
              ref={(el) => {
                if (i === index) el?.scrollIntoView({ block: 'nearest' });
              }}
            >
              <span className="quick-open__item">
                <span className="quick-open__name">{l.name}</span>
                <span className="quick-open__dir muted">
                  {l.id === current ? 'current' : (l.extensions ?? []).slice(0, 4).join(' ')}
                </span>
              </span>
            </li>
          ))}
          {items.length === 0 ? <li className="muted">No matching language</li> : null}
        </ul>
      </div>
    </div>
  );
}

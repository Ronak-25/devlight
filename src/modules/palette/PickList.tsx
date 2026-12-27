import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';

export interface PickItem {
  key: string;
  name: string;
  /** Beside the name, quieter. */
  detail?: string;
  /** Keys, at the end of the line. */
  keys?: string;
  depth?: number;
  /** File icon, by its key. */
  icon?: string;
}

/** Every word of the query, anywhere in the text; names that start with it first. */
export function filterItems<T extends PickItem>(items: readonly T[], query: string, ranked: boolean): readonly T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return items;
  const found = items.filter((i) => {
    const text = `${i.name} ${i.detail ?? ''}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  if (!ranked) return found;
  const rank = (i: T): number => {
    const name = i.name.toLowerCase();
    if (name.startsWith(words[0]!)) return 0;
    if (new RegExp(`\\b${words[0]!.replace(/[^\p{L}\p{N}]/gu, '\\$&')}`, 'u').test(name)) return 1;
    return name.includes(words[0]!) ? 2 : 3;
  };
  return found.map((i) => [rank(i), i] as const).sort((a, b) => a[0] - b[0]).map(([, i]) => i);
}

const MAX_SHOWN = 300;

/** A list to pick from by typing, over the window. Esc gives the keyboard back to where it was. */
export function PickList<T extends PickItem>({
  items,
  label,
  empty,
  ranked = false,
  start = 0,
  at,
  onPick,
  onClose,
}: {
  /** Null while it is read. */
  items: readonly T[] | null;
  label: string;
  empty: string;
  ranked?: boolean;
  /** The line marked first. */
  start?: number;
  /** Opens there, instead of at the top of the window. */
  at?: { x: number; y: number };
  onPick: (item: T) => void;
  onClose: () => void;
}) {
  // Before the input takes the focus.
  const [from] = useState(() => document.activeElement);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(start);
  const list = useRef<HTMLUListElement>(null);
  const shown = useMemo(() => filterItems(items ?? [], query, ranked).slice(0, MAX_SHOWN), [items, query, ranked]);

  useEffect(() => setIndex(query ? 0 : start), [query, start]);
  useEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: 'nearest' });
  }, [index, shown]);

  const close = (): void => {
    onClose();
    if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true });
  };
  const pick = (item: T | undefined): void => {
    if (!item) return;
    close();
    onPick(item);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'ArrowDown') setIndex((i) => Math.min(shown.length - 1, i + 1));
    else if (e.key === 'ArrowUp') setIndex((i) => Math.max(0, i - 1));
    else if (e.key === 'Enter') pick(shown[index]);
    else if (e.key === 'Escape') close();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div className={`modal-backdrop ${at ? 'modal-backdrop--clear' : 'modal-backdrop--top'}`} onMouseDown={close}>
      <div
        className={`quick-open ${at ? 'quick-open--at' : ''}`}
        style={at ? { left: Math.max(8, Math.min(at.x, window.innerWidth - 348)), top: at.y } : undefined}
        role="dialog" aria-label={label}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <input
          className="input"
          autoFocus
          placeholder={`${label}…`}
          value={query}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          aria-label={label}
        />
        <ul ref={list} className="quick-open__list" role="listbox">
          {shown.map((item, i) => (
            <li
              key={item.key}
              role="option"
              aria-selected={i === index}
              className={i === index ? 'is-selected' : ''}
              onMouseMove={() => setIndex(i)}
              onClick={() => pick(item)}
            >
              <span className="quick-open__item pick" style={item.depth && !query ? { paddingLeft: item.depth * 16 } : undefined}>
                {item.icon ? <span className="tree-row__icon" data-icon={item.icon} aria-hidden="true" /> : null}
                <span className="quick-open__name">{item.name}</span>
                {item.detail ? <span className="quick-open__dir muted">{item.detail}</span> : null}
                {item.keys ? <kbd className="pick__keys">{item.keys}</kbd> : null}
              </span>
            </li>
          ))}
          {items && shown.length === 0 ? <li className="muted">{items.length === 0 ? empty : 'Nothing matches'}</li> : null}
        </ul>
      </div>
    </div>
  );
}

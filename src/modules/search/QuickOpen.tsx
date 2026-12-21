import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { searchService } from '../../services/search';
import { notifyError } from '../../stores/notify';
import { setQuickOpen } from '../../stores/ui';
import type { QuickOpenItem } from '../../types/ipc';
import { fileIconKey } from '../explorer/fileIcon';
import { openFile } from '../editor/editorApi';

const LIMIT = 50;

export function QuickOpen() {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<QuickOpenItem[]>([]);
  const [index, setIndex] = useState(0);
  const [slow, setSlow] = useState(false);
  const seq = useRef(0);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const id = ++seq.current;
    const slowTimer = setTimeout(() => id === seq.current && setSlow(true), 200);
    const timer = setTimeout(() => {
      searchService
        .quickOpen(query, LIMIT)
        .then((res) => {
          if (id !== seq.current) return;
          setItems(res);
          setIndex(0);
        })
        .catch((e: unknown) => notifyError('Quick open failed', e))
        .finally(() => {
          if (id === seq.current) {
            clearTimeout(slowTimer);
            setSlow(false);
          }
        });
    }, 30);
    return () => {
      clearTimeout(timer);
      clearTimeout(slowTimer);
    };
  }, [query]);

  useEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const choose = (item: QuickOpenItem | undefined): void => {
    if (!item) return;
    setQuickOpen(false);
    void openFile(item.path);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'ArrowDown') setIndex((i) => Math.min(items.length - 1, i + 1));
    else if (e.key === 'ArrowUp') setIndex((i) => Math.max(0, i - 1));
    else if (e.key === 'Enter') choose(items[index]);
    else if (e.key === 'Escape') setQuickOpen(false);
    else return;
    e.preventDefault();
  };

  return (
    <div className="modal-backdrop modal-backdrop--top" onMouseDown={() => setQuickOpen(false)}>
      <div className="quick-open" role="dialog" aria-label="Go to file" onMouseDown={(e) => e.stopPropagation()}>
        <input
          className="input"
          autoFocus
          placeholder="Go to file…"
          value={query}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
          aria-label="File name"
        />
        {slow ? <div className="quick-open__status muted">Indexing workspace…</div> : null}
        <ul ref={list} className="quick-open__list" role="listbox">
          {items.map((item, i) => (
            <li
              key={item.path}
              role="option"
              aria-selected={i === index}
              className={i === index ? 'is-selected' : ''}
              onMouseMove={() => setIndex(i)}
              onClick={() => choose(item)}
            >
              <Highlighted text={item.relPath} positions={item.positions} />
            </li>
          ))}
          {!slow && items.length === 0 ? <li className="muted">No matching files</li> : null}
        </ul>
      </div>
    </div>
  );
}

function Highlighted({ text, positions }: { text: string; positions: number[] }) {
  const set = new Set(positions);
  const slash = text.lastIndexOf('/');
  const parts: React.ReactNode[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    parts.push(set.has(i) ? <b key={i}>{ch}</b> : ch);
  }
  return (
    <span className="quick-open__item">
      <span className="tree-row__icon" data-icon={fileIconKey(text.slice(slash + 1), 'file', false)} aria-hidden="true" />
      <span className="quick-open__name">{parts.slice(slash + 1)}</span>
      <span className="quick-open__dir muted">{slash >= 0 ? parts.slice(0, slash) : null}</span>
    </span>
  );
}

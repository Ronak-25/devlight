import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { searchService } from '../../services/search';
import { notifyError } from '../../stores/notify';
import { setQuickOpen } from '../../stores/ui';
import type { QuickOpenItem } from '../../types/ipc';
import { fileIconKey } from '../explorer/fileIcon';
import { openFile } from '../editor/editorApi';
import { activePath } from '../editor/editorStore';
import { recentFiles, withRecent } from '../editor/recentFiles';
import { fsService } from '../../services/fs';
import { useWorkspaceStore } from '../../stores/workspace';

const LIMIT = 50;
const RECENT = 20;

/** The files used last that are still there. */
async function readRecent(): Promise<string[]> {
  const list = recentFiles().slice(0, RECENT);
  const there = await Promise.all(list.map((path) => fsService.stat(path).then((s) => s.exists, () => false)));
  return list.filter((_, i) => there[i]);
}

export function QuickOpen() {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<QuickOpenItem[]>([]);
  const [index, setIndex] = useState(0);
  const [slow, setSlow] = useState(false);
  const [recentShown, setRecentShown] = useState(0);
  const [recent] = useState(readRecent);
  const seq = useRef(0);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const id = ++seq.current;
    const slowTimer = setTimeout(() => id === seq.current && setSlow(true), 200);
    const timer = setTimeout(() => {
      Promise.all([searchService.quickOpen(query, LIMIT), recent])
        .then(([res, files]) => {
          if (id !== seq.current) return;
          const list = withRecent(res, files, query, useWorkspaceStore.getState().current?.root ?? '', activePath());
          setItems(list.items);
          setRecentShown(query.trim() ? 0 : list.recent);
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
  }, [query, recent]);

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
              {i === 0 && recentShown > 0 ? <span className="quick-open__note">Recently opened</span> : null}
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

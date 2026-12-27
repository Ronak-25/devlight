import { useCallback, useEffect, useState, type KeyboardEvent } from 'react';
import { VirtualList } from '../../components/VirtualList';
import { historyService } from '../../services/dev';
import { toIpcError } from '../../services/ipc';
import type { FileVersion } from '../../types/ipc';
import { baseName, parentPath } from '../../utils/path';
import { onDocEvent } from '../editor/registry';
import { closeFileHistory, openVersion } from './gitActions';
import { useGitStore } from './gitStore';

const day = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
const kb = (n: number): string => (n < 1024 ? `${n} bytes` : `${(n / 1024).toFixed(1)} KB`);

/** Every kept save of one file, committed or not; picking one compares it with the file now. */
export default function LocalHistory({ repo, path }: { repo: string; path: string }) {
  const abs = `${repo}/${path}`;
  const [list, setList] = useState<FileVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);

  const load = useCallback(() => {
    historyService.list(abs).then(setList, (e: unknown) => setError(toIpcError(e).message));
  }, [abs]);
  useEffect(() => {
    load();
    return onDocEvent((e) => {
      if (e.type === 'saved' && e.path === abs) load();
    });
  }, [load, abs]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.defaultPrevented && !useGitStore.getState().diffShown) closeFileHistory();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const versions = list ?? [];
  const show = (i: number): void => {
    const v = versions[i];
    if (!v) return;
    setSelected(i);
    openVersion(repo, path, v.id);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setSelected((i) => Math.max(0, Math.min(versions.length - 1, (i ?? -1) + step)));
    } else if (e.key === 'Enter' && selected !== null) show(selected);
    else return;
    e.preventDefault();
  };

  return (
    <div className="file-history" role="region" aria-label={`Saved versions of ${path}`}>
      <header className="diff-view__header">
        <strong>Saved versions of {baseName(path)}</strong>
        <span className="diff-view__dir">{parentPath(path)}</span>
        <span className="scm__spacer" />
        <span className="muted">Kept on this Mac for 30 days</span>
        <button type="button" className="icon-btn diff-view__close" title="Close (Esc)" aria-label="Close" onClick={closeFileHistory} />
      </header>
      {error ? <p className="pad error-text">{error}</p> : null}
      {list?.length === 0 ? <p className="pad muted">No versions yet. DevLite keeps one each time you save this file.</p> : null}
      <VirtualList
        items={versions}
        rowHeight={30}
        getKey={(v) => String(v.id)}
        revealIndex={selected}
        ariaLabel={`Saved versions of ${baseName(path)}`}
        role="listbox"
        className="file-history__list"
        onKeyDown={onKeyDown}
        renderRow={(v, i) => (
          <div
            className={`file-history__row file-history__row--saved ${i === selected ? 'is-selected' : ''}`}
            role="option"
            aria-selected={i === selected}
            title="Click to compare it with the file now"
            onClick={() => show(i)}
          >
            <span className="file-history__subject">
              <span className="file-history__text">{time.format(v.id)}</span>
              {i === 0 ? <span className="file-history__what">Latest</span> : null}
            </span>
            <span className="git-graph__date">{day.format(v.id)}</span>
            <span className="git-graph__hash">{kb(v.size)}</span>
          </div>
        )}
      />
    </div>
  );
}

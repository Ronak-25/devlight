import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { gitService } from '../../services/git';
import { toIpcError } from '../../services/ipc';
import type { GitBranch } from '../../types/ipc';
import { checkout, createBranch } from './gitActions';
import { useGitStore } from './gitStore';

type Item = { kind: 'create'; name: string } | { kind: 'branch'; branch: GitBranch };

const close = (): void => useGitStore.setState({ branchPicker: false });

/** Switch to a local or remote branch, or create one from the typed name. */
export function BranchPicker() {
  const [branches, setBranches] = useState<GitBranch[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);

  useEffect(() => {
    gitService.branches().then(setBranches, (e: unknown) => setError(toIpcError(e).message));
  }, []);

  const items = useMemo<Item[]>(() => {
    const q = query.trim();
    const list = (branches ?? []).filter((b) => !q || b.name.toLowerCase().includes(q.toLowerCase()));
    // A remote branch that already has a local twin is just noise.
    const locals = new Set((branches ?? []).filter((b) => !b.remote).map((b) => b.name));
    const shown = list.filter((b) => !b.remote || !locals.has(b.name.slice(b.name.indexOf('/') + 1)));
    const out: Item[] = shown.map((branch) => ({ kind: 'branch', branch }));
    if (q && !(branches ?? []).some((b) => !b.remote && b.name === q)) out.unshift({ kind: 'create', name: q });
    return out;
  }, [branches, query]);

  const choose = (item: Item | undefined): void => {
    if (!item) return;
    if (item.kind === 'create') void createBranch(item.name);
    else if (!item.branch.current) void checkout(item.branch.name, item.branch.remote);
    else close();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'ArrowDown') setIndex((i) => Math.min(items.length - 1, i + 1));
    else if (e.key === 'ArrowUp') setIndex((i) => Math.max(0, i - 1));
    else if (e.key === 'Enter') choose(items[index]);
    else if (e.key === 'Escape') close();
    else return;
    e.preventDefault();
  };

  return (
    <div className="modal-backdrop modal-backdrop--top" onMouseDown={close}>
      <div className="quick-open" role="dialog" aria-label="Switch branch" onMouseDown={(e) => e.stopPropagation()}>
        <input
          className="input"
          autoFocus
          placeholder="Switch to a branch, or type a new branch name"
          value={query}
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={onKeyDown}
          aria-label="Branch"
        />
        <ul className="quick-open__list" role="listbox">
          {items.map((item, i) => (
            <li
              key={item.kind === 'create' ? '+create' : `${item.branch.remote ? 'r' : 'l'}:${item.branch.name}`}
              role="option"
              aria-selected={i === index}
              className={i === index ? 'is-selected' : ''}
              onMouseMove={() => setIndex(i)}
              onClick={() => choose(item)}
              ref={(el) => {
                if (i === index) el?.scrollIntoView({ block: 'nearest' });
              }}
            >
              {item.kind === 'create' ? (
                <span className="quick-open__item">
                  <span className="quick-open__name">+ Create branch “{item.name}”</span>
                  <span className="quick-open__dir muted">from the current commit</span>
                </span>
              ) : (
                <span className="quick-open__item">
                  <span className="quick-open__name">
                    {item.branch.current ? '● ' : ''}
                    {item.branch.name}
                  </span>
                  <span className="quick-open__dir muted">
                    {item.branch.remote ? 'remote' : (item.branch.upstream ?? '')} {item.branch.oid}
                  </span>
                </span>
              )}
            </li>
          ))}
          {branches === null && !error ? <li className="muted">Loading branches…</li> : null}
          {error ? <li className="error-text">{error}</li> : null}
        </ul>
      </div>
    </div>
  );
}

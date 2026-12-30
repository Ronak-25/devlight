import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { gitService } from '../../services/git';
import { toIpcError } from '../../services/ipc';
import type { GitBranch } from '../../types/ipc';
import { checkout, createBranch, openCreateBranchFrom, promptCreateBranch, selectRepo } from './gitActions';
import { copyText } from '../../utils/system';
import { useGitStore } from './gitStore';

type Item =
  | { kind: 'create'; name: string }
  | { kind: 'new' }
  | { kind: 'newFrom' }
  | { kind: 'branch'; branch: GitBranch }
  | { kind: 'tag'; name: string };

const close = (): void => useGitStore.setState({ branchPicker: false, branchFrom: false });

/**
 * Like VS Code's branch picker. Switch mode: "+ Create new branch…" and "+ Create new branch
 * from…" on top, then branches to switch to (or create one from the typed name). From mode
 * (Create Branch From…): the branches and tags a new branch can start from.
 */
export function BranchPicker() {
  const fromMode = useGitStore((s) => s.branchFrom);
  const repo = useGitStore((s) => s.repo);
  const repos = useGitStore((s) => s.repos);
  const busy = useGitStore((s) => s.busy !== null);
  const [branches, setBranches] = useState<GitBranch[] | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);

  useEffect(() => {
    let current = true;
    setBranches(null);
    setError(null);
    gitService.branches(repo).then(
      (b) => current && setBranches(b),
      (e: unknown) => current && setError(toIpcError(e).message),
    );
    return () => {
      current = false;
    };
  }, [repo]);
  useEffect(() => {
    setQuery('');
    setIndex(0);
    setTags([]);
    if (!fromMode) return;
    let current = true;
    gitService.tags(repo).then(
      (t) => current && setTags(t),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [fromMode, repo]);

  const items = useMemo<Item[]>(() => {
    const q = query.trim();
    const match = (name: string): boolean => !q || name.toLowerCase().includes(q.toLowerCase());
    const list = (branches ?? []).filter((b) => match(b.name));
    if (fromMode) {
      // Every branch (local and remote) and every tag can be a starting point.
      return [
        ...list.map<Item>((branch) => ({ kind: 'branch', branch })),
        ...tags.filter(match).map<Item>((name) => ({ kind: 'tag', name })),
      ];
    }
    // A remote branch that already has a local twin is just noise.
    const locals = new Set((branches ?? []).filter((b) => !b.remote).map((b) => b.name));
    const shown = list.filter((b) => !b.remote || !locals.has(b.name.slice(b.name.indexOf('/') + 1)));
    const out: Item[] = shown.map((branch) => ({ kind: 'branch', branch }));
    const actions: Item[] = [];
    if (q && !(branches ?? []).some((b) => !b.remote && b.name === q)) actions.push({ kind: 'create', name: q });
    else if (!q) actions.push({ kind: 'new' });
    if (!q || 'create new branch from'.includes(q.toLowerCase())) actions.push({ kind: 'newFrom' });
    return [...actions, ...out];
  }, [branches, tags, query, fromMode]);

  const choose = (item: Item | undefined): void => {
    if (!item) return;
    if (item.kind === 'create') void createBranch(item.name);
    else if (item.kind === 'new') void promptCreateBranch();
    else if (item.kind === 'newFrom') openCreateBranchFrom();
    else if (item.kind === 'tag') void promptCreateBranch(item.name);
    else if (fromMode) void promptCreateBranch(item.branch.name);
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

  const key = (item: Item): string =>
    item.kind === 'branch'
      ? `${item.branch.remote ? 'r' : 'l'}:${item.branch.name}`
      : item.kind === 'tag'
        ? `t:${item.name}`
        : `+${item.kind}`;

  return (
    <div className="modal-backdrop modal-backdrop--top" onMouseDown={close}>
      <div
        className="quick-open"
        role="dialog"
        aria-label={fromMode ? 'Create branch from' : 'Switch branch'}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <input
          key={fromMode ? 'from' : 'switch'}
          className="input"
          autoFocus
          placeholder={
            fromMode ? 'Select a branch or tag to create the new branch from' : 'Switch to a branch, or type a new branch name'
          }
          value={query}
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={onKeyDown}
          aria-label={fromMode ? 'Starting point' : 'Branch'}
        />
        {repos.length > 1 ? (
          <div className="branch-repos" role="tablist" aria-label="Repository">
            {repos.map((r) => (
              <button
                key={r.root}
                type="button"
                role="tab"
                aria-selected={r.root === repo}
                className="branch-repos__repo"
                title={`${r.root}\n${r.branch ?? 'Detached HEAD'}`}
                disabled={busy}
                // The caret stays in the field.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => selectRepo(r.root)}
              >
                {r.name}
              </button>
            ))}
          </div>
        ) : null}
        <ul className="quick-open__list" role="listbox">
          {items.map((item, i) => (
            <li
              key={key(item)}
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
              ) : item.kind === 'new' ? (
                <span className="quick-open__item">
                  <span className="quick-open__name">+ Create new branch…</span>
                </span>
              ) : item.kind === 'newFrom' ? (
                <span className="quick-open__item">
                  <span className="quick-open__name">+ Create new branch from…</span>
                </span>
              ) : item.kind === 'tag' ? (
                <span className="quick-open__item">
                  <span className="quick-open__name">{item.name}</span>
                  <span className="quick-open__dir muted">tag</span>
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
                  <button
                    type="button"
                    className="branch-copy"
                    tabIndex={-1}
                    title="Copy branch name"
                    aria-label={`Copy ${item.branch.name}`}
                    // The caret stays in the field.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => {
                      e.stopPropagation();
                      copyText(item.branch.name, 'the branch name');
                    }}
                  />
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

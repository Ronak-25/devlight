import './pulls.scss';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { githubService } from '../../services/dev';
import { gitService } from '../../services/git';
import { toIpcError } from '../../services/ipc';
import { markdownService } from '../../services/markdown';
import { notify, notifyError } from '../../stores/notify';
import type { GitBranch, PullRequest, PullRequests as Listing } from '../../types/ipc';
import { checkoutPullRequest, closePullRequests, push } from './gitActions';
import { useGitStore } from './gitStore';
import { draftText, newCommits } from './prDraft';

const REVIEW = { approved: 'Approved', changes: 'Changes requested', waiting: 'Needs review' } as const;
const CHECKS = { passed: 'Checks passed', failed: 'Checks failed', running: 'Checks running' } as const;
const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });

const openUrl = (url: string): void => void markdownService.openExternal(url).catch((e: unknown) => notifyError('Could not open the browser', e));

const HELP: Readonly<Record<Exclude<Listing['kind'], 'list'>, { text: string; command?: string }>> = {
  noGh: { text: 'Pull requests use GitHub’s own tool, gh. Install it, then refresh.', command: 'brew install gh' },
  notSignedIn: { text: 'Sign in to GitHub: Source Control → More Actions → GitHub Accounts → Add Account.' },
  notGitHub: { text: 'This repository has no remote on GitHub.' },
};

/** The repository's open pull requests, and a form for a new one. Asks GitHub only when opened or refreshed. */
export default function PullRequests() {
  const repo = useGitStore((s) => s.repo);
  const head = useGitStore((s) => s.status?.branch.head ?? null);
  const [data, setData] = useState<Listing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const got = await githubService.list(repo);
      if (useGitStore.getState().repo !== repo) return;
      setData(got);
      setError(null);
    } catch (e) {
      setError(toIpcError(e).message);
    } finally {
      setLoading(false);
    }
  }, [repo]);
  useEffect(() => {
    setData(null);
    setCreating(false);
    void load();
  }, [load]);

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented || useGitStore.getState().diffShown) return;
      if (creating) setCreating(false);
      else closePullRequests();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [creating]);

  const list = data?.kind === 'list' ? data : null;
  const own = list?.items.find((p) => p.head === head);
  const canCreate = list !== null && head !== null && head !== list.defaultBranch && !own;
  const checkout = async (p: PullRequest): Promise<void> => {
    setBusy(p.number);
    await checkoutPullRequest(p.number);
    setBusy(null);
  };

  return (
    <div className="file-history prs" role="region" aria-label="Pull requests">
      <header className="diff-view__header">
        <strong>{creating ? 'New pull request' : 'Pull requests'}</strong>
        <span className="scm__spacer" />
        {creating ? null : (
          <>
            {canCreate ? (
              <button type="button" className="btn btn--small btn--primary" onClick={() => setCreating(true)}>
                New Pull Request
              </button>
            ) : null}
            <button type="button" className="icon-btn scm__tool scm__tool--refresh" title="Refresh" aria-label="Refresh" disabled={loading} onClick={() => void load()} />
          </>
        )}
        <button type="button" className="icon-btn diff-view__close" title="Close (Esc)" aria-label="Close" onClick={closePullRequests} />
      </header>
      <div className={`scm__progress ${loading ? 'is-on' : ''}`} aria-hidden="true" />
      {error ? <p className="pad error-text">{error}</p> : null}
      {!data && !error ? <p className="pad muted">Asking GitHub…</p> : null}
      {data && data.kind !== 'list' ? (
        <p className="pad muted">
          {HELP[data.kind].text} {HELP[data.kind].command ? <code>{HELP[data.kind].command}</code> : null}
        </p>
      ) : null}
      {creating && list && head ? (
        <Create
          repo={repo}
          head={head}
          base={list.defaultBranch}
          onDone={(url) => {
            setCreating(false);
            void load();
            notify('Pull request created', 'info', [{ label: 'Open in Browser', run: () => openUrl(url) }]);
          }}
          onCancel={() => setCreating(false)}
        />
      ) : null}
      {list && !creating ? (
        <div className="prs__list">
          {list.items.length === 0 ? (
            <p className="pad muted">
              No open pull requests.{head === list.defaultBranch ? ` To make one, commit your work on a branch other than ${head}.` : ''}
            </p>
          ) : null}
          {list.items.map((p) => (
            <div key={p.number} className={`prs__row ${p.head === head ? 'is-current' : ''}`}>
              <div className="prs__main">
                <button type="button" className="prs__title" title={`Open ${p.url}`} onClick={() => openUrl(p.url)}>
                  {p.title}
                </button>
                <span className="prs__about">
                  <span>#{p.number}</span>
                  <span>{p.author}</span>
                  <span className="prs__branch" title={`${p.head} into ${p.base}`}>
                    {p.head} into {p.base}
                  </span>
                  <span>{day.format(new Date(p.updatedAt))}</span>
                </span>
              </div>
              <span className="prs__state">
                {p.draft ? <span className="prs__tag">Draft</span> : null}
                {p.review ? <span className={`prs__tag prs__tag--${p.review}`}>{REVIEW[p.review]}</span> : null}
                {p.checks ? <span className={`prs__tag prs__tag--${p.checks}`}>{CHECKS[p.checks]}</span> : null}
              </span>
              {p.head === head ? (
                <span className="prs__here">Your branch</span>
              ) : (
                <button type="button" className="btn btn--small" disabled={busy !== null} title={`Switch to ${p.head}`} onClick={() => void checkout(p)}>
                  {busy === p.number ? 'Checking out…' : 'Check Out'}
                </button>
              )}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

interface CreateProps {
  repo: string | null;
  head: string;
  base: string;
  onDone: (url: string) => void;
  onCancel: () => void;
}

function Create({ repo, head, base: first, onDone, onCancel }: CreateProps) {
  const branch = useGitStore((s) => s.status?.branch ?? null);
  const changes = useGitStore((s) => s.status?.entries.length ?? 0);
  const [base, setBase] = useState(first);
  const [branches, setBranches] = useState<GitBranch[]>([]);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [draft, setDraft] = useState(false);
  const [count, setCount] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const needsPush = !branch?.upstream || branch.ahead > 0;

  useEffect(() => {
    void gitService.branches(repo).then(setBranches, () => undefined);
  }, [repo]);
  useEffect(() => {
    let current = true;
    void gitService.log(repo, 0, 300).then(
      (log) => {
        if (!current) return;
        const mine = newCommits(log.commits, branch?.oid ?? null, base);
        const text = draftText(mine, head);
        setCount(mine.length);
        // Never over what the user has typed.
        setTitle((t) => t || text.title);
        setBody((b) => b || text.body);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [repo, base, head, branch?.oid]);

  const names = [...new Set([first, ...branches.filter((b) => b.remote).map((b) => b.name.split('/').slice(1).join('/'))])].filter((n) => n && n !== head && n !== 'HEAD');

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!title.trim() || busy) return;
    setError(null);
    try {
      if (needsPush) {
        setBusy('Pushing…');
        await push();
        const now = useGitStore.getState();
        if (!now.status?.branch.upstream || now.status.branch.ahead > 0) {
          setError(now.error ?? 'The branch could not be pushed.');
          return;
        }
      }
      setBusy('Creating…');
      onDone(await githubService.create(repo, { title: title.trim(), body, head, base, draft }));
    } catch (err) {
      setError(toIpcError(err).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <form className="prs__form" onSubmit={(e) => void submit(e)}>
      <div className="prs__into">
        <code>{head}</code>
        <span>into</span>
        <select className="input" aria-label="Base branch" value={base} onChange={(e) => setBase(e.target.value)}>
          {names.map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
        {count ? <span className="muted">{count === 1 ? '1 commit' : `${count} commits`}</span> : null}
      </div>
      <label className="prs__field">
        Title
        <input className="input" value={title} autoFocus onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="prs__field">
        Description
        <textarea className="input" rows={8} value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
      <label className="prs__draft">
        <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} />
        Draft: not ready for review yet
      </label>
      {changes > 0 ? <p className="muted">{changes === 1 ? '1 changed file is' : `${changes} changed files are`} not committed and will not be part of it.</p> : null}
      {error ? <p className="error-text">{error}</p> : null}
      <div className="prs__actions">
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn btn--primary" disabled={!title.trim() || busy !== null}>
          {busy ?? (needsPush ? 'Push and Create' : 'Create Pull Request')}
        </button>
      </div>
    </form>
  );
}

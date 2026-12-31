import './account.scss';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { gitService } from '../../services/git';
import { toIpcError } from '../../services/ipc';
import { terminalService } from '../../services/terminal';
import { notify, notifyError } from '../../stores/notify';
import type { GithubAccount } from '../../types/ipc';
import { newTerminal } from '../terminal/terminalActions';
import { closeAccounts, readAccount, useAccount } from './account';
import { useGitStore } from './gitStore';

/** Which GitHub account this repository pushes with, and who its commits are by. */
export default function AccountDialog() {
  const repo = useGitStore((s) => s.repo);
  const name = useGitStore((s) => s.repos.find((r) => r.root === s.repo)?.name ?? 'this repository');
  const now = useAccount((s) => (s.repo === repo ? s.now : null));
  const [accounts, setAccounts] = useState<GithubAccount[] | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const [from] = useState(() => document.activeElement);

  const load = useCallback(async () => {
    setError(null);
    await readAccount();
    try {
      setAccounts(await gitService.accounts(repo));
    } catch (e) {
      setAccounts([]);
      setError(toIpcError(e).message);
    }
  }, [repo]);
  useEffect(() => {
    void load();
    // Back from signing in with the browser.
    const back = (): void => void load();
    window.addEventListener('focus', back);
    return () => window.removeEventListener('focus', back);
  }, [load]);
  // Saving takes the pressed button away, and the focus with it: Esc is heard from anywhere.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      closeAccounts();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  useEffect(() => {
    box.current?.focus();
    return () => {
      if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true });
    };
  }, [from]);

  const choose = async (login: string | null): Promise<void> => {
    setBusy(true);
    try {
      useAccount.setState({ repo, now: await gitService.chooseAccount(repo, login) });
      notify(login ? `${name} now pushes and pulls as ${login}` : `${name} uses this Mac’s own GitHub sign-in again`);
    } catch (e) {
      setError(toIpcError(e).message);
    } finally {
      setBusy(false);
    }
  };
  const inTerminal = async (command: string): Promise<void> => {
    closeAccounts();
    const id = await newTerminal();
    if (id !== null) await terminalService.write(id, `${command}\r`).catch((e: unknown) => notifyError('Could not run it', e));
  };

  return (
    <div className="modal-backdrop" onMouseDown={closeAccounts}>
      <div
        ref={box}
        className="modal accounts"
        role="dialog"
        aria-modal="true"
        aria-label="GitHub accounts"
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="accounts__head">
          <h2 className="modal__title">GitHub accounts</h2>
          <button type="button" className="popup__close" aria-label="Close" title="Close (Esc)" onClick={closeAccounts} />
        </header>
        <p className="accounts__lead">
          Pick the account for <strong>{name}</strong>
          {now?.github ? <span className="accounts__at">{now.github}</span> : null}. Your other projects keep theirs, and a push from the terminal uses it too.
        </p>
        {error ? <p className="error-text">{error}</p> : null}
        {accounts === undefined ? <p className="muted">Asking GitHub…</p> : null}
        {accounts === null ? (
          <div className="accounts__empty">
            <p>GitHub accounts come from GitHub’s own tool, gh, which keeps the sign-ins safe in your keychain.</p>
            <button type="button" className="btn btn--primary" onClick={() => void inTerminal('brew install gh')}>
              Install gh in Terminal
            </button>
          </div>
        ) : null}
        {accounts && now && !now.github ? <p className="muted">This repository has no remote on GitHub, so there is no account to choose.</p> : null}
        {accounts && now?.github ? (
          <div className="accounts__list" role="radiogroup" aria-label="Account for this repository">
            {accounts.map((a) => (
              <Option key={a.login} on={now.login === a.login} busy={busy} title={a.login} onPick={() => void choose(a.login)}>
                {a.canPush === true ? <span className="accounts__tag is-yes">Can push here</span> : a.canPush === false ? <span className="accounts__tag is-no">No push access</span> : null}
              </Option>
            ))}
            <Option on={now.login === null} busy={busy} title="Not set" about="Whatever sign-in this Mac uses by itself" onPick={() => void choose(null)} />
          </div>
        ) : null}
        {accounts ? (
          <button type="button" className="btn btn--small accounts__add" onClick={() => void inTerminal('gh auth login --hostname github.com --git-protocol https --web')}>
            Add Account…
          </button>
        ) : null}
        {now ? <Identity key={`${now.name}|${now.email}|${now.ownIdentity}`} repo={repo} /> : null}
      </div>
    </div>
  );
}

interface OptionProps {
  on: boolean;
  busy: boolean;
  title: string;
  about?: string;
  onPick: () => void;
  children?: React.ReactNode;
}

function Option({ on, busy, title, about, onPick, children }: OptionProps) {
  return (
    <button type="button" role="radio" aria-checked={on} className={`accounts__one ${on ? 'is-on' : ''}`} disabled={busy} onClick={() => (on ? undefined : onPick())}>
      <span className="accounts__dot" aria-hidden="true" />
      <span className="accounts__name">
        {title}
        {about ? <small>{about}</small> : null}
      </span>
      {children}
    </button>
  );
}

/** The name and address in the commits: GitHub shows a commit under the account that has the address. */
function Identity({ repo }: { repo: string | null }) {
  const now = useAccount((s) => s.now);
  const [name, setName] = useState(now?.name ?? '');
  const [email, setEmail] = useState(now?.email ?? '');
  const [error, setError] = useState<string | null>(null);
  const save = async (own: boolean): Promise<void> => {
    try {
      useAccount.setState({ repo, now: await gitService.identify(repo, own ? name.trim() : null, own ? email.trim() : null) });
      notify(own ? `Commits here are now by ${name.trim()}` : 'Commits here use this Mac’s name again');
    } catch (e) {
      setError(toIpcError(e).message);
    }
  };
  const changed = name.trim() !== (now?.name ?? '') || email.trim() !== (now?.email ?? '');
  return (
    <form
      className="accounts__who"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void save(true);
      }}
    >
      <h3>Commits here are by</h3>
      <div className="accounts__fields">
        <input className="input" aria-label="Name" placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
        <input className="input" aria-label="Email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <p className="muted">GitHub shows a commit under the account that has this email address.</p>
      {error ? <p className="error-text">{error}</p> : null}
      <div className="accounts__actions">
        {now?.ownIdentity ? (
          <button type="button" className="btn btn--small" onClick={() => void save(false)}>
            Use This Mac’s
          </button>
        ) : null}
        <button type="submit" className="btn btn--small" disabled={!changed || !name.trim() || !email.trim()}>
          Save for This Repository
        </button>
      </div>
    </form>
  );
}

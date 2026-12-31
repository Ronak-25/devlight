/** Which GitHub account the repository shown pushes with, and its pages on GitHub. */
import { create } from 'zustand';
import { gitService } from '../../services/git';
import { markdownService } from '../../services/markdown';
import { notify, notifyError } from '../../stores/notify';
import type { RepoAccount } from '../../types/ipc';
import { useGitStore } from './gitStore';

interface AccountState {
  /** The repository `now` is about. */
  repo: string | null;
  now: RepoAccount | null;
  /** The GitHub Accounts dialog is open. */
  open: boolean;
}

export const useAccount = create<AccountState>()(() => ({ repo: null, now: null, open: false }));

/** Reads Git's settings of the repository shown; asks nobody on the internet. */
export async function readAccount(): Promise<void> {
  const { repo, view } = useGitStore.getState();
  if (view !== 'repo') {
    useAccount.setState({ repo: null, now: null });
    return;
  }
  const now = await gitService.account(repo).catch(() => null);
  if (useGitStore.getState().repo === repo) useAccount.setState({ repo, now });
}

/** Read again when another repository is shown, and when DevLite comes back to the front. */
export function followAccount(): () => void {
  const stop = useGitStore.subscribe((s, prev) => {
    if (s.repo !== prev.repo || s.view !== prev.view) void readAccount();
  });
  const back = (): void => void readAccount();
  window.addEventListener('focus', back);
  void readAccount();
  return () => {
    stop();
    window.removeEventListener('focus', back);
  };
}

export const openAccounts = (): void => useAccount.setState({ open: true });
export const closeAccounts = (): void => useAccount.setState({ open: false });

/** What Git says when GitHub knows the account, or none, but does not let it in. */
const REFUSED = /permission to \S+ denied|repository not found|error: 403|could not read (username|password)|authentication failed|invalid username or (password|token)|permission denied \(publickey\)/i;

/** A push or pull that GitHub refused is most often the wrong account: offers to choose another. */
export function offerAccount(message: string): boolean {
  if (!REFUSED.test(message) || !useAccount.getState().now?.github) return false;
  notify('GitHub did not let this account in. Another of your accounts may be the right one.', 'error', [{ label: 'Choose Account', run: openAccounts }]);
  return true;
}

// ---- pages on GitHub ------------------------------------------------------------------------------

const open = (url: string): void => void markdownService.openExternal(url).catch((e: unknown) => notifyError('Could not open the browser', e));
const path = (s: string): string => s.split('/').map(encodeURIComponent).join('/');

export const commitUrl = (github: string, hash: string): string => `https://github.com/${github}/commit/${hash}`;
export const lineUrl = (github: string, hash: string, file: string, line: number): string => `https://github.com/${github}/blob/${hash}/${path(file)}#L${line}`;

/** The repository's "owner/name"; null when it is not on GitHub. */
export async function githubOf(repo: string | null): Promise<string | null> {
  const s = useAccount.getState();
  if (s.repo === repo && s.now) return s.now.github;
  return (await gitService.account(repo).catch(() => null))?.github ?? null;
}

export async function openCommitOnGithub(repo: string | null, hash: string): Promise<void> {
  const at = await githubOf(repo);
  if (at) open(commitUrl(at, hash));
  else notify('This repository has no remote on GitHub.');
}

export async function openLineOnGithub(repo: string | null, hash: string, file: string, line: number): Promise<void> {
  const at = await githubOf(repo);
  if (at) open(lineUrl(at, hash, file, line));
  else notify('This repository has no remote on GitHub.');
}

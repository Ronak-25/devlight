import { call } from './ipc';
import type {
  GitBase,
  GitBlock,
  GitFileAuthors,
  GitFileLog,
  GitLineAuthor,
  GitBranch,
  GitCommitDetails,
  GitCommitResult,
  GitDiffContents,
  GitLog,
  GitPullMode,
  GitRemoteResult,
  GitRepo,
  GitCheckoutMode,
  GitState,
  GithubAccount,
  RepoAccount,
} from '../types/ipc';

/** The repository a call is for: one of `repos()`, or null for the one the project's folder is in. */
type At = string | null;

export const gitService = {
  repos: (): Promise<GitRepo[] | null> => call('git_repos'),
  status: (repo: At): Promise<GitState> => call('git_status', { repo }),
  stage: (repo: At, paths: string[]): Promise<null> => call('git_stage', { repo, paths }),
  unstage: (repo: At, paths: string[]): Promise<null> => call('git_unstage', { repo, paths }),
  discard: (repo: At, paths: string[]): Promise<null> => call('git_discard', { repo, paths }),
  stash: (repo: At, message: string | null): Promise<null> => call('git_stash', { repo, message }),
  stashPop: (repo: At): Promise<null> => call('git_stash_pop', { repo }),
  stashCount: (repo: At): Promise<number> => call('git_stash_count', { repo }),
  undoLastCommit: (repo: At): Promise<null> => call('git_undo_last_commit', { repo }),
  commit: (repo: At, message: string, amend: boolean): Promise<GitCommitResult> => call('git_commit', { repo, message, amend }),
  push: (repo: At): Promise<GitRemoteResult> => call('git_push', { repo }),
  pull: (repo: At, mode?: GitPullMode): Promise<GitRemoteResult> => call('git_pull', mode ? { repo, mode } : { repo }),
  fetch: (repo: At): Promise<GitRemoteResult> => call('git_fetch', { repo }),
  operation: (repo: At, abort: boolean): Promise<null> => call('git_operation', { repo, abort }),
  branches: (repo: At): Promise<GitBranch[]> => call('git_branches', { repo }),
  checkout: (repo: At, name: string, remote: boolean, mode?: GitCheckoutMode): Promise<null> =>
    call('git_checkout', mode ? { repo, name, remote, mode } : { repo, name, remote }),
  createBranch: (repo: At, name: string, from?: string): Promise<null> =>
    call('git_create_branch', from ? { repo, name, from } : { repo, name }),
  tags: (repo: At): Promise<string[]> => call('git_tags', { repo }),
  diff: (repo: At, path: string, origPath: string | null, staged: boolean, conflicted: boolean): Promise<GitDiffContents> =>
    call('git_diff', { repo, path, origPath, staged, conflicted }),
  log: (repo: At, skip: number, limit: number): Promise<GitLog> => call('git_log', { repo, skip, limit }),
  applyBlock: (repo: At, path: string, origPath: string | null, staged: boolean, block: GitBlock): Promise<null> =>
    call('git_apply_block', { repo, path, origPath, staged, block }),
  base: (repo: At, path: string, known: string | null): Promise<GitBase> => call('git_base', { repo, path, known }),
  fileLog: (repo: At, path: string, skip: number, limit: number): Promise<GitFileLog> => call('git_file_log', { repo, path, skip, limit }),
  commitDiff: (repo: At, hash: string, path: string, origPath: string | null): Promise<GitDiffContents> =>
    call('git_commit_diff', { repo, hash, path, origPath }),
  blameLine: (repo: At, path: string, line: number, text: string | null): Promise<GitLineAuthor | null> =>
    call('git_blame_line', { repo, path, line, text }),
  blameFile: (repo: At, path: string, text: string | null): Promise<GitFileAuthors | null> => call('git_blame_file', { repo, path, text }),
  searchLog: (repo: At, words: string, limit: number): Promise<GitLog> => call('git_search_log', { repo, words, limit }),
  account: (repo: At): Promise<RepoAccount> => call('git_account', { repo }),
  /** Accounts signed in with `gh`; null: it is not installed. Asks GitHub which of them may push. */
  accounts: (repo: At): Promise<GithubAccount[] | null> => call('github_accounts', { repo }),
  chooseAccount: (repo: At, login: string | null): Promise<RepoAccount> => call('git_account_choose', { repo, login }),
  identify: (repo: At, name: string | null, email: string | null): Promise<RepoAccount> => call('git_identity', { repo, name, email }),
  commitDetails: (repo: At, hash: string): Promise<GitCommitDetails> => call('git_commit_details', { repo, hash }),
};

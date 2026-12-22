import { call } from './ipc';
import type {
  GitBranch,
  GitCommitDetails,
  GitCommitResult,
  GitDiffContents,
  GitLog,
  GitRemoteResult,
  GitCheckoutMode,
  GitState,
} from '../types/ipc';

export const gitService = {
  status: (): Promise<GitState> => call('git_status'),
  stage: (paths: string[]): Promise<null> => call('git_stage', { paths }),
  unstage: (paths: string[]): Promise<null> => call('git_unstage', { paths }),
  discard: (paths: string[]): Promise<null> => call('git_discard', { paths }),
  stash: (message: string | null): Promise<null> => call('git_stash', { message }),
  stashPop: (): Promise<null> => call('git_stash_pop'),
  stashCount: (): Promise<number> => call('git_stash_count'),
  undoLastCommit: (): Promise<null> => call('git_undo_last_commit'),
  commit: (message: string, amend: boolean): Promise<GitCommitResult> => call('git_commit', { message, amend }),
  push: (): Promise<GitRemoteResult> => call('git_push'),
  pull: (): Promise<GitRemoteResult> => call('git_pull'),
  fetch: (): Promise<GitRemoteResult> => call('git_fetch'),
  branches: (): Promise<GitBranch[]> => call('git_branches'),
  checkout: (name: string, remote: boolean, mode?: GitCheckoutMode): Promise<null> =>
    call('git_checkout', mode ? { name, remote, mode } : { name, remote }),
  createBranch: (name: string, from?: string): Promise<null> =>
    call('git_create_branch', from ? { name, from } : { name }),
  tags: (): Promise<string[]> => call('git_tags'),
  diff: (path: string, origPath: string | null, staged: boolean, conflicted: boolean): Promise<GitDiffContents> =>
    call('git_diff', { path, origPath, staged, conflicted }),
  log: (skip: number, limit: number): Promise<GitLog> => call('git_log', { skip, limit }),
  commitDetails: (hash: string): Promise<GitCommitDetails> => call('git_commit_details', { hash }),
};

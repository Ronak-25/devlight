import { Channel } from '@tauri-apps/api/core';
import { call } from './ipc';
import type {
  BuiltProgram,
  ClaudeBefore,
  ClaudeChange,
  ClaudeCodeInfo,
  DebugKind,
  Draft,
  EditorRules,
  FileVersion,
  PullRequests,
  TestReport,
} from '../types/ipc';

export const historyService = {
  /** Newest first. */
  list: (path: string): Promise<FileVersion[]> => call('history_list', { path }),
  read: (path: string, id: number): Promise<string> => call('history_read', { path, id }),
};

export const draftService = {
  /** `content` null: saved, or not wanted any more. */
  set: (path: string, content: string | null, mtimeMs = 0): Promise<null> => call('draft_set', { path, content, mtimeMs }),
  list: (): Promise<Draft[]> => call('draft_list'),
};

export const editorRules = (path: string): Promise<EditorRules | null> => call('editor_rules', { path });

export const testService = {
  /** `group`: the name is a group's, so everything under it runs. */
  run: (path: string, name: string | null, group: boolean): Promise<TestReport> => call('test_run', { path, name, group }),
  stop: (): Promise<null> => call('test_stop'),
};

export const debugService = {
  start: (kind: DebugKind, onMessage: (json: string) => void): Promise<number> => {
    const channel = new Channel<string>();
    channel.onmessage = onMessage;
    return call('debug_start', { kind, onMessage: channel });
  },
  send: (id: number, message: string): Promise<null> => call('debug_send', { id, message }),
  stop: (): Promise<null> => call('debug_stop'),
  build: (path: string): Promise<BuiltProgram[]> => call('debug_build', { path }),
};

export const githubService = {
  list: (repo: string | null): Promise<PullRequests> => call('github_list', { repo }),
  create: (repo: string | null, pr: { title: string; body: string; head: string; base: string; draft: boolean }): Promise<string> =>
    call('github_create', { repo, ...pr }),
  checkout: (repo: string | null, number: number): Promise<null> => call('github_checkout', { repo, number }),
};

export const claudeCodeService = {
  info: (): Promise<ClaudeCodeInfo> => call('claude_code_info'),
  start: (resume: string | null, chat: string | null, remote: boolean, prompt: string | null, onData: (bytes: Uint8Array) => void): Promise<number> => {
    const channel = new Channel<ArrayBuffer>();
    channel.onmessage = (buf) => onData(new Uint8Array(buf));
    return call('claude_code_start', { resume, chat, remote, prompt, cols: 80, rows: 24, onData: channel });
  },
};

export const claudeChangesService = {
  list: (): Promise<ClaudeChange[]> => call('claude_changes_list'),
  before: (path: string): Promise<ClaudeBefore> => call('claude_changes_before', { path }),
  settle: (path: string, before: string | null, live: boolean): Promise<null> => call('claude_changes_settle', { path, before, live }),
};

export const notifyUser = (title: string, body: string): Promise<boolean> => call('notify_user', { title, body });

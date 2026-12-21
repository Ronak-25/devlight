import { Channel } from '@tauri-apps/api/core';
import { call } from './ipc';
import type { CheckResult, CheckTool, LspInstanceStatus, LspResolution, LspStarted } from '../types/ipc';

export const lspService = {
  resolve: (languageId: string, path: string): Promise<LspResolution> => call('lsp_resolve', { languageId, path }),
  start: (serverId: string, root: string, onMessage: (json: string) => void): Promise<LspStarted> => {
    const channel = new Channel<string>();
    channel.onmessage = onMessage;
    return call('lsp_start', { serverId, root, onMessage: channel });
  },
  send: (instanceId: number, message: string): Promise<null> => call('lsp_send', { instanceId, message }),
  docOpened: (instanceId: number): Promise<null> => call('lsp_doc_opened', { instanceId }),
  docClosed: (instanceId: number): Promise<null> => call('lsp_doc_closed', { instanceId }),
  status: (): Promise<LspInstanceStatus[]> => call('lsp_status'),
  stop: (instanceId: number): Promise<null> => call('lsp_stop', { instanceId }),
  check: (tool: CheckTool, path: string | null): Promise<CheckResult> => call('check_run', { tool, path }),
  prettier: (path: string, text: string): Promise<string | null> => call('format_prettier', { path, text }),
};

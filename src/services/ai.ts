import { Channel } from '@tauri-apps/api/core';
import { call } from './ipc';
import type { AiChatRequest, AiCompleteRequest, AiEditRequest, AiEvent, AiStatus } from '../types/ipc';

/** Claude AI. Every request runs in the backend; the API key never comes to the page. */
export const aiService = {
  status: (): Promise<AiStatus> => call('ai_status'),
  setKey: (key: string): Promise<AiStatus> => call('ai_set_key', { key }),
  clearKey: (): Promise<AiStatus> => call('ai_clear_key'),
  /** Resolves when Claude has finished (or was stopped); events arrive on `onEvent` meanwhile. */
  chat: (request: AiChatRequest, onEvent: (e: AiEvent) => void): Promise<null> => {
    const channel = new Channel<AiEvent>();
    channel.onmessage = onEvent;
    return call('ai_chat', { request, onEvent: channel });
  },
  /** ⌘K: the code that replaces the selection, or `null` when stopped. */
  edit: (request: AiEditRequest, onEvent: (e: AiEvent) => void): Promise<string | null> => {
    const channel = new Channel<AiEvent>();
    channel.onmessage = onEvent;
    return call('ai_edit', { request, onEvent: channel });
  },
  complete: (request: AiCompleteRequest): Promise<string | null> => call('ai_complete', { request }),
  /** From the staged changes, or all of them when nothing is staged. Null when stopped. */
  commitMessage: (id: string, model: string, repo: string | null): Promise<string | null> => call('ai_commit_message', { id, model, repo }),
  cancel: (id: string): Promise<null> => call('ai_cancel', { id }),
  decide: (id: string, toolId: string, approved: boolean): Promise<null> => call('ai_decide', { id, toolId, approved }),
};

let seq = 0;
/** A request id unique in this page. */
export function newRequestId(kind: string): string {
  seq += 1;
  return `${kind}-${Date.now().toString(36)}-${seq}`;
}

import { Channel } from '@tauri-apps/api/core';
import { call } from './ipc';
import type { QuickOpenItem, SearchEvent, SearchOptions } from '../types/ipc';

export const searchService = {
  quickOpen: (query: string, limit = 50): Promise<QuickOpenItem[]> => call('quick_open', { query, limit }),
  /** Starts a search; events arrive on `onEvent`. Resolves when the search has finished. */
  searchText: (options: SearchOptions, onEvent: (e: SearchEvent) => void): Promise<null> => {
    const channel = new Channel<SearchEvent>();
    channel.onmessage = onEvent;
    return call('search_text', { options, onEvent: channel });
  },
  cancel: (): Promise<null> => call('cancel_search'),
};

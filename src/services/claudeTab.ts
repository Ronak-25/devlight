import { call } from './ipc';
import type { ClaudeInsets } from '../types/ipc';

/** The Claude tab: claude.ai in a webview of its own, run by the backend. */
export const claudeTabService = {
  /** Creates it the first time, then brings it to the front at `insets`. */
  open: (insets: ClaudeInsets): Promise<null> => call('claude_tab_open', { insets }),
  /** Destroys its webview (the sign-in stays). */
  close: (): Promise<null> => call('claude_tab_close'),
  /** Loads the page again and checks the connection (Retry). */
  reload: (): Promise<null> => call('claude_tab_reload'),
  openInBrowser: (): Promise<null> => call('claude_tab_open_in_browser'),
  /** The tab steps back (stays loaded); the Welcome page comes forward. */
  hide: (): Promise<null> => call('claude_tab_hide'),
  /** A menu or dialog of the page is open over the tab: it steps aside meanwhile. */
  cover: (covered: boolean): Promise<null> => call('claude_tab_cover', { covered }),
};

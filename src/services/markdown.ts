import { call } from './ipc';
import type { RenderedMarkdown } from '../types/ipc';

export const markdownService = {
  render: (text: string, path: string | null): Promise<RenderedMarkdown> => call('markdown_render', { text, path }),
  openExternal: (url: string): Promise<null> => call('open_external', { url }),
};

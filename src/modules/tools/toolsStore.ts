import { create } from 'zustand';
import { useLayoutStore } from '../../stores/layout';
import { setBottomView } from '../../stores/ui';

export type ToolId = 'ports' | 'env' | 'jwt' | 'base64' | 'url' | 'time' | 'json' | 'uuid';

export const TOOLS: ReadonlyArray<readonly [ToolId, string, string]> = [
  ['ports', 'Busy ports', 'See what uses a port, and free it'],
  ['env', '.env files', 'Find names that are missing in one of them'],
  ['jwt', 'JWT', 'Read what a token holds'],
  ['base64', 'Base64', 'Encode and decode text'],
  ['url', 'URL', 'Encode and decode text in addresses'],
  ['time', 'Time', 'Unix times and dates'],
  ['json', 'JSON', 'Format, check or put on one line'],
  ['uuid', 'UUID', 'Make random IDs'],
];

/** `input`: what was typed in each tool, while DevLite is open. */
export const useToolsStore = create<{ tool: ToolId; input: Partial<Record<ToolId, string>> }>()(() => ({ tool: 'ports', input: {} }));

export function openTool(tool: ToolId): void {
  useToolsStore.setState({ tool });
  setBottomView('tools');
  const layout = useLayoutStore.getState();
  if (!layout.visible.bottom) layout.toggle('bottom');
}

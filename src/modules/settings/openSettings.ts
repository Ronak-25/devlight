import { hideClaudeTab, useProjectTabs } from '../../stores/projectTabs';
import { useUiStore } from '../../stores/ui';

/** ⌘, : over the project, so the Claude tab steps back. */
export function openSettings(): void {
  open('general');
}
export function openShortcuts(): void {
  open('shortcuts');
}
function open(settingsPage: 'general' | 'shortcuts'): void {
  if (useProjectTabs.getState().claude.active) hideClaudeTab();
  useUiStore.setState({ settings: true, settingsPage });
}
export const closeSettings = (): void => useUiStore.setState({ settings: false });

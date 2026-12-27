import { hideClaudeTab, useProjectTabs } from '../../stores/projectTabs';
import { useUiStore } from '../../stores/ui';

/** ⌘, : over the project, so the Claude tab steps back. */
export function openSettings(): void {
  if (useProjectTabs.getState().claude.active) hideClaudeTab();
  useUiStore.setState({ settings: true });
}
export const closeSettings = (): void => useUiStore.setState({ settings: false });

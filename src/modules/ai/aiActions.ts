import { useLayoutStore } from '../../stores/layout';
import { useAiStore } from './aiStore';

/** ⌘L: opens the Claude chat and puts the cursor in it; from the chat box, closes it again. */
export function openClaudeChat(): void {
  const layout = useLayoutStore.getState();
  const inChat = document.activeElement?.classList.contains('ai-composer__input') ?? false;
  if (layout.visible.right && layout.rightView === 'claude' && inChat) {
    layout.toggleRight('claude');
    return;
  }
  layout.showRight('claude');
  useAiStore.setState((s) => ({ view: s.status?.credential === 'none' ? s.view : 'chat', focusTick: s.focusTick + 1 }));
}

/** The top bar's Claude button: shows or hides the chat. */
export function toggleClaudeChat(): void {
  useLayoutStore.getState().toggleRight('claude');
}

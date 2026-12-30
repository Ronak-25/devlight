import { useEffect } from 'react';
import { isChoosing, mayChange, setOwnKeys } from '../modules/settings/customKeys';
import { useSettingsStore } from '../modules/settings/settingsStore';
import { isMacPlatform, matchShortcut } from '../utils/shortcuts';

export type ShortcutTable = ReadonlyArray<readonly [shortcut: string, run: () => void]>;

/** Listens for the given shortcuts, or for the keys the user chose in their place. */
export function useGlobalShortcuts(table: ShortcutTable): void {
  useEffect(() => {
    const mac = isMacPlatform();
    setOwnKeys(table.map(([k]) => k));
    const chosen = (usual: string): string | undefined => (mayChange(usual) ? useSettingsStore.getState().keys[usual] : undefined);
    // The user's own keys come first, before the editor: they were chosen for this.
    const onChosen = (event: KeyboardEvent): void => {
      if (isChoosing()) return;
      for (const [usual, run] of table) {
        const now = chosen(usual);
        if (!now || !matchShortcut(event, now, mac)) continue;
        event.preventDefault();
        event.stopPropagation();
        run();
        return;
      }
    };
    const onKey = (event: KeyboardEvent): void => {
      // The editor (or a dialog) already handled this key.
      if (event.defaultPrevented || isChoosing()) return;
      for (const [usual, run] of table) {
        if (!chosen(usual) && matchShortcut(event, usual, mac)) {
          event.preventDefault();
          run();
          return;
        }
      }
    };
    window.addEventListener('keydown', onChosen, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onChosen, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [table]);
}

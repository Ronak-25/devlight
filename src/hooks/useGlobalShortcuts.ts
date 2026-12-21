import { useEffect } from 'react';
import { isMacPlatform, matchShortcut } from '../utils/shortcuts';

export type ShortcutTable = ReadonlyArray<readonly [shortcut: string, run: () => void]>;

/** Registers one window-level keydown listener for the given table. */
export function useGlobalShortcuts(table: ShortcutTable): void {
  useEffect(() => {
    const mac = isMacPlatform();
    const onKey = (event: KeyboardEvent): void => {
      // The editor (or a dialog) already handled this key.
      if (event.defaultPrevented) return;
      for (const [shortcut, run] of table) {
        if (matchShortcut(event, shortcut, mac)) {
          event.preventDefault();
          run();
          return;
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [table]);
}

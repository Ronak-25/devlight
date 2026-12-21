export interface KeyLike {
  key: string;
  /** Physical key (e.g. "KeyZ"). On macOS, Option changes `key` (⌥Z → "Ω"), so letters/digits also match by code. */
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

export const isMacPlatform = (): boolean =>
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);

/**
 * Matches a shortcut like "Mod+Shift+P". `Mod` is Cmd on macOS and Ctrl elsewhere.
 * Modifiers must match exactly, so "Mod+B" does not fire for "Mod+Shift+B".
 */
export function matchShortcut(event: KeyLike, shortcut: string, mac: boolean): boolean {
  const parts = shortcut.split('+');
  const key = parts.pop();
  if (!key) return false;
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  const wantMeta = mods.has('meta') || (mac && mods.has('mod'));
  const wantCtrl = mods.has('ctrl') || (!mac && mods.has('mod'));
  return (
    event.metaKey === wantMeta &&
    event.ctrlKey === wantCtrl &&
    event.shiftKey === mods.has('shift') &&
    event.altKey === mods.has('alt') &&
    keyMatches(event, key)
  );
}

function keyMatches(event: KeyLike, key: string): boolean {
  if (event.key.toLowerCase() === key.toLowerCase()) return true;
  if (!event.code || key.length !== 1) return false;
  const k = key.toUpperCase();
  if (k >= 'A' && k <= 'Z') return event.code === `Key${k}`;
  if (k >= '0' && k <= '9') return event.code === `Digit${k}`;
  return false;
}

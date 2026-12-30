/** The user's own keys for DevLite's shortcuts: the usual key of each, and what it is now. */
import type { KeyLike } from '../../utils/shortcuts';
import { keysOf, SHORTCUTS } from './shortcutList';

export type CustomKeys = Readonly<Record<string, string>>;

/** In the Mac's menu: the system answers to these before the page does. */
const FIXED = new Set(['Mod+O', 'Mod+Shift+N', 'Mod+,']);
/** The app's own keys (App.tsx), known once it runs. The others belong to the editor or a panel. */
const own = new Set<string>();
export function setOwnKeys(keys: readonly string[]): void {
  own.clear();
  for (const k of keys) if (!FIXED.has(k)) own.add(k);
}
export const mayChange = (usual: string): boolean => own.has(usual);

/** A key is being chosen in Settings: it runs nothing. */
let choosing = false;
export const isChoosing = (): boolean => choosing;
export const setChoosing = (on: boolean): void => void (choosing = on);

const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Fn', 'Dead', 'Unidentified', 'Process']);

/** The key press as "Mod+Shift+P"; null while only ⌘, ⌥ … are down. */
export function shortcutOf(e: KeyLike, mac: boolean): string | null {
  if (MODIFIERS.has(e.key)) return null;
  const physical = /^(?:Key([A-Z])|Digit(\d))$/.exec(e.code ?? '');
  // A digit with Shift is its sign (⇧1 is !): matched, and shown, as the digit.
  const key = physical?.[1] ?? physical?.[2] ?? (e.key.length === 1 ? e.key.toUpperCase() : e.key);
  const mods = [(mac ? e.metaKey : e.ctrlKey) && 'Mod', mac && e.ctrlKey && 'Ctrl', !mac && e.metaKey && 'Meta', e.altKey && 'Alt', e.shiftKey && 'Shift'];
  return [...mods.filter(Boolean), key].join('+');
}

const RESERVED = ['Mod+Q', 'Mod+C', 'Mod+V', 'Mod+X', 'Mod+A', 'Mod+Z', 'Mod+Shift+Z', 'Mod+Y', 'Mod+H', 'Mod+Alt+H', 'Mod+M', 'Mod+Tab', 'Mod+ ', 'Ctrl+C', 'Ctrl+D', 'Ctrl+Z'];

const same = (a: string, b: string): boolean => {
  const norm = (s: string): string => [...s.split('+').slice(0, -1).sort(), s.split('+').pop()!.toLowerCase()].join('+');
  return norm(a) === norm(b);
};

export const current = (usual: string, keys: CustomKeys): string => (own.has(usual) ? (keys[usual] ?? usual) : usual);

/** Why `next` cannot be the key for `usual`; null if it can. */
export function refusal(usual: string, next: string, keys: CustomKeys, mac: boolean): string | null {
  const parts = next.split('+');
  const key = parts.pop()!;
  const say = keysOf(next, mac).join(' ');
  if (!key) return 'The + key cannot be used.';
  if (!/^F\d+$/.test(key) && !parts.some((m) => m !== 'Shift')) return `${say} is for typing. Add ${mac ? '⌘, ⌃ or ⌥' : 'Ctrl or Alt'}.`;
  if (RESERVED.some((r) => same(r, next))) return `${say} belongs to the system or the terminal.`;
  for (const [, list] of SHORTCUTS) {
    for (const [what, ...all] of list) {
      if (all.some((k) => k !== usual && same(current(k, keys), next))) return `${say} is already used: ${what}.`;
    }
  }
  return null;
}

/** Well-formed entries only, from what was saved. */
export function parseKeys(raw: unknown): CustomKeys {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const ok = (s: unknown): s is string => typeof s === 'string' && s.length <= 40 && /^(?:(?:Mod|Ctrl|Alt|Shift|Meta)\+)*[^+]+$/.test(s);
  return Object.fromEntries(Object.entries(raw).filter(([k, v]) => ok(k) && ok(v) && k !== v).slice(0, 100)) as CustomKeys;
}

/** "⇧⌘P" as it is now, for lists that show the usual keys. */
export function shownKeys(glyphs: string, keys: CustomKeys): string {
  const sorted = (s: string): string => [...s].sort().join('');
  for (const [usual, now] of Object.entries(keys)) {
    if (own.has(usual) && sorted(keysOf(usual, true).join('')) === sorted(glyphs)) return keysOf(now, true).join('');
  }
  return glyphs;
}

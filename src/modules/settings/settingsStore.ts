import { create } from 'zustand';
import { kv } from '../../services/kv';
import { parseKeys, type CustomKeys } from './customKeys';

export type ThemeName = 'dark' | 'light';
export type AutoSave = 'off' | 'afterDelay' | 'onFocusChange';

export interface EditorSettings {
  /** The theme shown now. */
  theme: ThemeName;
  /** The theme changes with the Mac's light or dark mode. */
  followSystem: boolean;
  fontSize: number;
  autoSave: AutoSave;
  autoSaveDelayMs: number;
  wordWrap: boolean;
  /** Format the file when it is saved with ⌘S. */
  formatOnSave: boolean;
  /** Changes of a file: two versions side by side, or one column. */
  diffLayout: 'split' | 'unified';
  /** Who last changed the line the cursor is on, at the end of the line. */
  lineAuthor: boolean;
  /** The line above the code: folders, file and function. */
  pathBar: boolean;
  /** The function or class the first line is in stays at the top. */
  stickyScroll: boolean;
  /** Commands to go on with, while one is typed in the terminal. */
  suggestCommands: boolean;
  /** A Mac notification when work ends while the user is elsewhere. */
  notifications: boolean;
  /** Look for a new version of DevLite by itself. */
  checkUpdates: boolean;
  /** Shortcuts with a key of the user's own: the usual key, and the new one. */
  keys: CustomKeys;
}

export const DEFAULT_SETTINGS: EditorSettings = {
  theme: 'dark',
  followSystem: false,
  fontSize: 13,
  autoSave: 'off',
  autoSaveDelayMs: 1000,
  wordWrap: false,
  formatOnSave: false,
  diffLayout: 'split',
  lineAuthor: true,
  pathBar: true,
  stickyScroll: true,
  suggestCommands: true,
  notifications: true,
  checkUpdates: true,
  keys: {},
};

const KEY = 'settings.editor';
export const FONT_SIZE_RANGE = [8, 32] as const;

/** Accepts only well-typed fields from persisted JSON; everything else falls back to defaults. */
export function parseSettings(raw: unknown): EditorSettings {
  const s: EditorSettings = { ...DEFAULT_SETTINGS };
  if (typeof raw !== 'object' || raw === null) return s;
  const r = raw as Record<string, unknown>;
  if (r['theme'] === 'dark' || r['theme'] === 'light') s.theme = r['theme'];
  const fs = r['fontSize'];
  if (typeof fs === 'number' && Number.isFinite(fs)) s.fontSize = Math.round(Math.min(FONT_SIZE_RANGE[1], Math.max(FONT_SIZE_RANGE[0], fs)));
  const as = r['autoSave'];
  if (as === 'off' || as === 'afterDelay' || as === 'onFocusChange') s.autoSave = as;
  const d = r['autoSaveDelayMs'];
  if (typeof d === 'number' && Number.isFinite(d)) s.autoSaveDelayMs = Math.min(60_000, Math.max(200, Math.round(d)));
  for (const k of ['wordWrap', 'formatOnSave', 'lineAuthor', 'followSystem', 'pathBar', 'stickyScroll', 'suggestCommands', 'notifications', 'checkUpdates'] as const) {
    const v = r[k];
    if (typeof v === 'boolean') s[k] = v;
  }
  if (r['diffLayout'] === 'split' || r['diffLayout'] === 'unified') s.diffLayout = r['diffLayout'];
  s.keys = parseKeys(r['keys']);
  return s;
}

export const useSettingsStore = create<EditorSettings>()(() => ({ ...DEFAULT_SETTINGS }));

export function applySettingsToDocument(s: EditorSettings): void {
  const el = document.documentElement;
  el.dataset['theme'] = s.theme;
  el.style.setProperty('--editor-font-size', `${s.fontSize}px`);
}

const LIGHT = '(prefers-color-scheme: light)';
const systemTheme = (): ThemeName => (window.matchMedia?.(LIGHT).matches ? 'light' : 'dark');

function show(s: EditorSettings): EditorSettings {
  const next = s.followSystem ? { ...s, theme: systemTheme() } : s;
  useSettingsStore.setState(next);
  applySettingsToDocument(next);
  return next;
}

let persistTimer: ReturnType<typeof setTimeout> | undefined;

export function updateSettings(patch: Partial<EditorSettings>): void {
  // A theme picked by hand stays, whatever the Mac does.
  const followSystem = patch.theme !== undefined ? { followSystem: false } : {};
  const next = show(parseSettings({ ...useSettingsStore.getState(), ...followSystem, ...patch }));
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = undefined;
    void kv.set(KEY, next).catch(() => undefined);
  }, 300);
}

export async function loadSettings(): Promise<void> {
  const saved = await kv.get(KEY).catch(() => undefined);
  // Changed here while it was read: that is newer.
  if (persistTimer === undefined) show(parseSettings(saved));
}

/** Follows the Mac's light or dark mode, and what another project tab changed meanwhile. */
export function watchSettings(): () => void {
  const system = window.matchMedia?.(LIGHT);
  const onSystem = (): void => {
    const s = useSettingsStore.getState();
    if (s.followSystem) show(s);
  };
  const onVisible = (): void => {
    if (document.visibilityState === 'visible') void loadSettings();
  };
  system?.addEventListener('change', onSystem);
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    system?.removeEventListener('change', onSystem);
    document.removeEventListener('visibilitychange', onVisible);
  };
}

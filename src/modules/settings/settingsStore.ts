import { create } from 'zustand';
import { kv } from '../../services/kv';

export type ThemeName = 'dark' | 'light';
export type AutoSave = 'off' | 'afterDelay' | 'onFocusChange';

export interface EditorSettings {
  theme: ThemeName;
  fontSize: number;
  autoSave: AutoSave;
  autoSaveDelayMs: number;
  wordWrap: boolean;
}

export const DEFAULT_SETTINGS: EditorSettings = {
  theme: 'dark',
  fontSize: 13,
  autoSave: 'off',
  autoSaveDelayMs: 1000,
  wordWrap: false,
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
  if (typeof r['wordWrap'] === 'boolean') s.wordWrap = r['wordWrap'];
  return s;
}

export const useSettingsStore = create<EditorSettings>()(() => ({ ...DEFAULT_SETTINGS }));

export function applySettingsToDocument(s: EditorSettings): void {
  const el = document.documentElement;
  el.dataset['theme'] = s.theme;
  el.style.setProperty('--editor-font-size', `${s.fontSize}px`);
}

let persistTimer: ReturnType<typeof setTimeout> | undefined;

export function updateSettings(patch: Partial<EditorSettings>): void {
  const next = parseSettings({ ...useSettingsStore.getState(), ...patch });
  useSettingsStore.setState(next);
  applySettingsToDocument(next);
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => void kv.set(KEY, next).catch(() => undefined), 300);
}

export async function loadSettings(): Promise<void> {
  const s = parseSettings(await kv.get(KEY).catch(() => undefined));
  useSettingsStore.setState(s);
  applySettingsToDocument(s);
}

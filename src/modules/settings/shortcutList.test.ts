import { describe, expect, it } from 'vitest';
import app from '../../app/App.tsx?raw';
import { findShortcuts, keysOf, SHORTCUTS } from './shortcutList';

const all = SHORTCUTS.flatMap(([, list]) => list.flatMap(([, ...keys]) => keys));

describe('keyboard shortcuts', () => {
  it('has every shortcut of the app', () => {
    const table = app.slice(app.indexOf('useMemo<ShortcutTable>'), app.indexOf('useGlobalShortcuts(shortcuts)'));
    const real = [...table.matchAll(/\[\s*'((?:\\.|[^'])+)',/g)].map((m) => m[1]!.replace('\\\\', '\\'));
    expect(real.length).toBeGreaterThan(35);
    expect(real.filter((k) => !all.includes(k))).toEqual([]);
  });

  it('shows keys as the system does', () => {
    expect(keysOf('Mod+Shift+P', true)).toEqual(['⇧', '⌘', 'P']);
    expect(keysOf('Mod+Shift+P', false)).toEqual(['Ctrl', 'Shift', 'P']);
    expect(keysOf('Mod+-', true)).toEqual(['⌘', '-']);
    expect(keysOf('F5', true)).toEqual(['F5']);
  });

  it('finds by words and by keys', () => {
    const names = (q: string): string[] => findShortcuts(q, true).flatMap(([, l]) => l.map(([w]) => w));
    expect(names('close tab')).toEqual(['Close tab', 'Close other tabs', 'Open the last closed tab again']);
    expect(names('⌘P')).toContain('Go to file');
    expect(names('cmd p')).toContain('Go to file');
    expect(names('terminal')).toContain('Take the suggested command');
    expect(names('zzz')).toEqual([]);
  });
});

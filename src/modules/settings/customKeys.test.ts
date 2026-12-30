import { beforeEach, describe, expect, it } from 'vitest';
import { current, mayChange, parseKeys, refusal, setOwnKeys, shortcutOf, shownKeys } from './customKeys';

const key = (k: string, code = '', mods = ''): Parameters<typeof shortcutOf>[0] => ({
  key: k,
  code,
  metaKey: mods.includes('m'),
  ctrlKey: mods.includes('c'),
  altKey: mods.includes('a'),
  shiftKey: mods.includes('s'),
});

describe('own shortcuts', () => {
  beforeEach(() => setOwnKeys(['Mod+P', 'Mod+B', 'Mod+O', 'F5', 'Shift+Alt+F']));

  it('names what is pressed', () => {
    expect(shortcutOf(key('Shift', 'ShiftLeft', 'ms'), true)).toBeNull();
    expect(shortcutOf(key('π', 'KeyP', 'ma'), true)).toBe('Mod+Alt+P');
    expect(shortcutOf(key('!', 'Digit1', 'ms'), true)).toBe('Mod+Shift+1');
    expect(shortcutOf(key('e', 'KeyE', 'c'), false)).toBe('Mod+E');
    expect(shortcutOf(key('F6', 'F6'), true)).toBe('F6');
  });

  it('changes only its own keys, not those of the Mac menu', () => {
    expect(mayChange('Mod+P')).toBe(true);
    expect(mayChange('Mod+O')).toBe(false);
    expect(mayChange('Mod+D')).toBe(false);
    expect(current('Mod+O', { 'Mod+O': 'F6' })).toBe('Mod+O');
  });

  it('refuses keys that would be missed elsewhere', () => {
    expect(refusal('Mod+P', 'Mod+E', {}, true)).toBeNull();
    expect(refusal('Mod+P', 'F6', {}, true)).toBeNull();
    expect(refusal('Mod+P', 'Shift+E', {}, true)).toContain('typing');
    expect(refusal('Mod+P', 'Mod+C', {}, true)).toContain('system');
    expect(refusal('Mod+P', 'Shift+Mod+K', {}, true)).toContain('Delete the line');
    expect(refusal('Mod+P', 'Mod+B', {}, true)).toContain('sidebar');
    // Free once the other one has moved; its own usual key always is.
    expect(refusal('Mod+P', 'Mod+B', { 'Mod+B': 'F6' }, true)).toBeNull();
    expect(refusal('Mod+P', 'Mod+P', { 'Mod+P': 'F6' }, true)).toBeNull();
  });

  it('reads saved keys and shows them in the palette', () => {
    expect(parseKeys({ 'Mod+P': 'Mod+E', 'Mod+B': 'Mod+B', x: 5, 'Bad+Q': 'F6' })).toEqual({ 'Mod+P': 'Mod+E' });
    expect(parseKeys([1])).toEqual({});
    expect(shownKeys('⌘P', { 'Mod+P': 'Mod+Shift+E' })).toBe('⇧⌘E');
    expect(shownKeys('⇧⌥F', { 'Shift+Alt+F': 'F6' })).toBe('F6');
    expect(shownKeys('⌘S', { 'Mod+P': 'Mod+E' })).toBe('⌘S');
  });
});

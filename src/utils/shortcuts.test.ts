import { matchShortcut, type KeyLike } from './shortcuts';

const ev = (key: string, mods: Partial<KeyLike> = {}): KeyLike => ({
  key,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...mods,
});

describe('matchShortcut', () => {
  it('maps Mod to Cmd on macOS', () => {
    expect(matchShortcut(ev('b', { metaKey: true }), 'Mod+B', true)).toBe(true);
    expect(matchShortcut(ev('b', { ctrlKey: true }), 'Mod+B', true)).toBe(false);
  });

  it('maps Mod to Ctrl elsewhere', () => {
    expect(matchShortcut(ev('b', { ctrlKey: true }), 'Mod+B', false)).toBe(true);
    expect(matchShortcut(ev('b', { metaKey: true }), 'Mod+B', false)).toBe(false);
  });

  it('requires exact modifiers', () => {
    expect(matchShortcut(ev('B', { metaKey: true, shiftKey: true }), 'Mod+B', true)).toBe(false);
    expect(matchShortcut(ev('B', { metaKey: true, shiftKey: true }), 'Mod+Shift+B', true)).toBe(true);
  });

  it('matches Option-modified letters by physical key', () => {
    expect(matchShortcut(ev('Ω', { altKey: true, code: 'KeyZ' }), 'Alt+z', true)).toBe(true);
    expect(matchShortcut(ev('∫', { altKey: true, metaKey: true, code: 'KeyB' }), 'Mod+Alt+B', true)).toBe(true);
  });
});

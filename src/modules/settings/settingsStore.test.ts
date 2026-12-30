import { DEFAULT_SETTINGS, parseSettings } from './settingsStore';

describe('parseSettings', () => {
  it('falls back to defaults for junk', () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings({ theme: 'neon', fontSize: 'big', autoSave: 1, formatOnSave: 'yes', diffLayout: 'three' })).toEqual(DEFAULT_SETTINGS);
  });
  it('keeps valid values and clamps numbers', () => {
    const s = parseSettings({ theme: 'light', fontSize: 100, autoSave: 'afterDelay', autoSaveDelayMs: 5, wordWrap: true, formatOnSave: true, lineAuthor: false, diffLayout: 'unified', followSystem: true, pathBar: false, stickyScroll: false, suggestCommands: false, notifications: false, checkUpdates: false, keys: { 'Mod+P': 'F6', 'Mod+B': 7 } });
    expect(s).toEqual({ theme: 'light', fontSize: 32, autoSave: 'afterDelay', autoSaveDelayMs: 200, wordWrap: true, formatOnSave: true, lineAuthor: false, diffLayout: 'unified', followSystem: true, pathBar: false, stickyScroll: false, suggestCommands: false, notifications: false, checkUpdates: false, keys: { 'Mod+P': 'F6' } });
  });
});

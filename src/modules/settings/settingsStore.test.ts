import { DEFAULT_SETTINGS, parseSettings } from './settingsStore';

describe('parseSettings', () => {
  it('falls back to defaults for junk', () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings({ theme: 'neon', fontSize: 'big', autoSave: 1 })).toEqual(DEFAULT_SETTINGS);
  });
  it('keeps valid values and clamps numbers', () => {
    const s = parseSettings({ theme: 'light', fontSize: 100, autoSave: 'afterDelay', autoSaveDelayMs: 5, wordWrap: true });
    expect(s).toEqual({ theme: 'light', fontSize: 32, autoSave: 'afterDelay', autoSaveDelayMs: 200, wordWrap: true });
  });
});

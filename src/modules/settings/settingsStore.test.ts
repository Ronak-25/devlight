import { DEFAULT_SETTINGS, parseSettings, stepZoom, useSettingsStore } from './settingsStore';

describe('parseSettings', () => {
  it('falls back to defaults for junk', () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings({ theme: 'neon', fontSize: 'big', autoSave: 1, formatOnSave: 'yes', diffLayout: 'three' })).toEqual(DEFAULT_SETTINGS);
  });
  it('zooms in steps, and drops a zoom that is not one', () => {
    expect(parseSettings({ zoom: 7 }).zoom).toBe(100);
    useSettingsStore.setState({ zoom: 175 });
    stepZoom(1);
    stepZoom(1);
    expect(useSettingsStore.getState().zoom).toBe(200);
    stepZoom(0);
    stepZoom(-1);
    expect(useSettingsStore.getState().zoom).toBe(90);
    stepZoom(0);
  });

  it('keeps valid values and clamps numbers', () => {
    const s = parseSettings({ theme: 'light', fontSize: 100, zoom: 125, autoSave: 'afterDelay', autoSaveDelayMs: 5, wordWrap: true, formatOnSave: true, lineAuthor: false, diffLayout: 'unified', followSystem: true, pathBar: false, stickyScroll: false, suggestCommands: false, notifications: false, checkUpdates: false, keys: { 'Mod+P': 'F6', 'Mod+B': 7 } });
    expect(s).toEqual({ theme: 'light', fontSize: 32, zoom: 125, autoSave: 'afterDelay', autoSaveDelayMs: 200, wordWrap: true, formatOnSave: true, lineAuthor: false, diffLayout: 'unified', followSystem: true, pathBar: false, stickyScroll: false, suggestCommands: false, notifications: false, checkUpdates: false, keys: { 'Mod+P': 'F6' } });
  });
});

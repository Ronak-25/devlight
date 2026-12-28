import { create } from 'zustand';
import type { UpdateInfo } from '../types/ipc';
import { appService } from '../services/app';
import { runningInTauri } from '../services/ipc';
import { kv } from '../services/kv';
import { markdownService } from '../services/markdown';
import { useSettingsStore } from '../modules/settings/settingsStore';
import { notifyError } from './notify';

/** The version the card already opened for by itself: once each. The status bar keeps showing it. */
const TOLD = 'settings.updateTold';

interface UpdateState {
  /** A newer version than this one, if there is one. */
  available: UpdateInfo | null;
  /** The card in the corner: the new version, or (after Download) how to install it. */
  card: 'closed' | 'new' | 'install';
}

export const useUpdateStore = create<UpdateState>()(() => ({ available: null, card: 'closed' }));

export function setFound(found: UpdateInfo): void {
  if (found.newer) useUpdateStore.setState({ available: found });
  else useUpdateStore.setState({ available: null, card: 'closed' });
}

export function openUpdateCard(): void {
  useUpdateStore.setState((s) => ({ card: s.card === 'closed' ? 'new' : s.card }));
}

export function closeUpdateCard(): void {
  useUpdateStore.setState({ card: 'closed' });
}

/** The installer in the browser; without one for this computer, the release page. */
export async function getUpdate(found: UpdateInfo): Promise<void> {
  const url = found.download ?? found.url;
  if (!url) return;
  try {
    await markdownService.openExternal(url);
    useUpdateStore.setState({ card: found.download ? 'install' : 'closed' });
  } catch (e) {
    notifyError('Could not open the download', e);
  }
}

export async function showReleaseNotes(found: UpdateInfo): Promise<void> {
  if (!found.url) return;
  await markdownService.openExternal(found.url).catch((e: unknown) => notifyError('Could not open the release page', e));
}

/** DevLite's own check: says something only when there is a newer version. */
export async function lookForUpdate(): Promise<void> {
  if (!runningInTauri() || !useSettingsStore.getState().checkUpdates || document.visibilityState !== 'visible') return;
  // Offline, or GitHub is busy: the next check may work.
  const found = await appService.checkUpdate(false).catch(() => null);
  if (!found) return;
  setFound(found);
  if (!found.newer || (await kv.get(TOLD).catch(() => undefined)) === found.latest) return;
  void kv.set(TOLD, found.latest).catch(() => undefined);
  openUpdateCard();
}

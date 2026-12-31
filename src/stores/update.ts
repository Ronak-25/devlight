import { create } from 'zustand';
import type { UpdateInfo } from '../types/ipc';
import { appService } from '../services/app';
import { runningInTauri } from '../services/ipc';
import { kv } from '../services/kv';
import { updateService } from '../services/tools';
import { markdownService } from '../services/markdown';
import { useSettingsStore } from '../modules/settings/settingsStore';
import { notifyError } from './notify';

/** The version the card already opened for by itself: once each. The status bar keeps showing it. */
const TOLD = 'settings.updateTold';

interface UpdateState {
  /** A newer version than this one, if there is one. */
  available: UpdateInfo | null;
  /** The card in the corner: the new version, or (after Download) how to install it. */
  card: 'closed' | 'new' | 'install' | 'move';
  /** DevLite's own installing: how far the download is, or ready for a restart. */
  own: 'none' | number | 'ready';
}

export const useUpdateStore = create<UpdateState>()(() => ({ available: null, card: 'closed', own: 'none' }));

export function setFound(found: UpdateInfo): void {
  // One that waits for a restart stays, whatever GitHub says now.
  if (useUpdateStore.getState().own !== 'none') return;
  if (found.newer) useUpdateStore.setState({ available: found });
  else useUpdateStore.setState((s) => ({ available: null, card: s.card === 'move' ? s.card : 'closed' }));
}

export function openUpdateCard(): void {
  useUpdateStore.setState((s) => ({ card: s.card === 'install' ? s.card : 'new' }));
}

export function closeUpdateCard(): void {
  useUpdateStore.setState({ card: 'closed' });
}

/** Downloads the new version and gets it ready. The installed one stays until the restart. */
export async function installUpdate(found: UpdateInfo): Promise<void> {
  if (useUpdateStore.getState().own !== 'none') return;
  useUpdateStore.setState({ own: 0 });
  try {
    await updateService.get((own) => {
      if (typeof useUpdateStore.getState().own === 'number') useUpdateStore.setState({ own });
    });
    useUpdateStore.setState({ own: 'ready', card: 'new' });
  } catch (e) {
    useUpdateStore.setState({ own: 'none' });
    notifyError('DevLite was not updated', e, [{ label: 'Download in the Browser', run: () => void getUpdate(found) }]);
  }
}

/** Started from the disk image or the downloads: DevLite offers to go where apps live. */
export async function lookAtPlace(): Promise<void> {
  if (!runningInTauri() || document.visibilityState !== 'visible') return;
  if (!(await updateService.outOfPlace().catch(() => false))) return;
  // A new version goes to Applications by itself, so that card says enough.
  useUpdateStore.setState((s) => (s.card === 'closed' && s.available === null ? { card: 'move' } : {}));
}

export async function moveToApplications(): Promise<void> {
  await updateService.move().catch((e: unknown) => notifyError('DevLite was not moved', e));
}

/** Asks about unsaved work first, as Quit does; “Cancel” there leaves everything as it is. */
export async function restartToUpdate(): Promise<void> {
  await updateService.restart().catch((e: unknown) => notifyError('Could not restart', e));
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

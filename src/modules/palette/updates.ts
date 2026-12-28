import { appService } from '../../services/app';
import { notify, notifyError } from '../../stores/notify';
import { openUpdateCard, setFound } from '../../stores/update';

/** The user asks: GitHub is asked now, and the answer is said either way. */
export async function checkForUpdates(): Promise<void> {
  notify('Looking for a new version…');
  try {
    const found = await appService.checkUpdate(true);
    setFound(found);
    if (found.latest === null) notify(`No release of DevLite is published yet. This is version ${found.current}.`);
    else if (!found.newer) notify(`DevLite is up to date (version ${found.current}).`);
    else openUpdateCard();
  } catch (e) {
    notifyError('Could not check for updates', e);
  }
}

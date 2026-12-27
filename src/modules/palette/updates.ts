import { appService } from '../../services/app';
import { markdownService } from '../../services/markdown';
import { askChoice } from '../../stores/dialog';
import { notify, notifyError } from '../../stores/notify';

/** Asks GitHub for the newest release, only when the user does. Installing it stays with them. */
export async function checkForUpdates(): Promise<void> {
  notify('Looking for a new version…');
  try {
    const found = await appService.checkUpdate();
    if (found.latest === null) notify(`No release of DevLite is published yet. This is version ${found.current}.`);
    else if (!found.newer) notify(`DevLite is up to date (version ${found.current}).`);
    else {
      const choice = await askChoice({
        title: `DevLite ${found.latest} is available`,
        message: `This is version ${found.current}. The release page has the download and what changed.`,
        choices: [
          { id: 'open', label: 'Open Release Page', primary: true },
          { id: 'later', label: 'Later' },
        ],
      });
      if (choice === 'open' && found.url) await markdownService.openExternal(found.url);
    }
  } catch (e) {
    notifyError('Could not check for updates', e);
  }
}

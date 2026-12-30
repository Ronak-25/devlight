import { appService } from '../../services/app';
import { notify, notifyError } from '../../stores/notify';
import { toolsService } from '../../services/tools';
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

/** `devlite .` in any terminal opens that folder here. */
export async function installCommand(): Promise<void> {
  try {
    const path = await toolsService.installCommand();
    notify(`Installed. In a terminal, “devlite .” opens a folder and “devlite notes.md” a file (${path})`, 'info', [{ label: 'OK', run: () => undefined }]);
  } catch (e) {
    notifyError('Could not install the command', e);
  }
}

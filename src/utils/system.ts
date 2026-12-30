import { fsService } from '../services/fs';
import { notify, notifyError } from '../stores/notify';

const platform = typeof navigator === 'undefined' ? '' : navigator.platform;

/** What the system calls it. */
export const REVEAL_LABEL = /^Win/.test(platform) ? 'Show in File Explorer' : /^Linux/.test(platform) ? 'Show in File Manager' : 'Show in Finder';

export function revealInFinder(path: string): void {
  void fsService.reveal(path).catch((e: unknown) => notifyError('Could not show it', e));
}

/** `what`: "the branch name" … */
export function copyText(text: string, what: string): void {
  void navigator.clipboard.writeText(text).then(
    () => notify(`Copied ${what}`),
    () => notify('Could not copy to the clipboard', 'error'),
  );
}

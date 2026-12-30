import { toolsService } from '../../services/tools';
import { openFile } from './editorApi';

/** Opens the files that were double-clicked in the Finder, or given to `devlite` in a terminal. */
export async function openGivenFiles(): Promise<void> {
  const files = await toolsService.openedFiles().catch(() => []);
  for (const f of files) await openFile(f).catch(() => undefined);
}

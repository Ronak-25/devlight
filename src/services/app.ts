import type { UpdateInfo } from '../types/ipc';
import { call, runningInTauri } from './ipc';

export const appService = {
  /** The newest published release on GitHub. Without `force`, an answer of the last hours is enough. */
  checkUpdate: (force: boolean): Promise<UpdateInfo> => call('update_check', { force }),
};

/** Tells the backend the first frame has painted (used for startup benchmarking). */
export async function markReady(): Promise<void> {
  if (!runningInTauri()) return;
  try {
    await call('mark_ready');
  } catch {
    // Startup marker is diagnostics only; never block the UI on it.
  }
}

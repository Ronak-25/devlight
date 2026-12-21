import { call, runningInTauri } from './ipc';

/** Tells the backend the first frame has painted (used for startup benchmarking). */
export async function markReady(): Promise<void> {
  if (!runningInTauri()) return;
  try {
    await call('mark_ready');
  } catch {
    // Startup marker is diagnostics only; never block the UI on it.
  }
}

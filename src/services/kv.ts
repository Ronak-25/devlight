import { call, runningInTauri } from './ipc';

/** JSON values persisted in the app database under namespaced keys (`settings.*`, `session.*`). */
export const kv = {
  async get(key: string): Promise<unknown> {
    if (!runningInTauri()) return undefined;
    const raw = await call('kv_get', { key });
    if (raw === null) return undefined;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return undefined;
    }
  },
  async set(key: string, value: unknown): Promise<void> {
    if (!runningInTauri()) return;
    await call('kv_set', { key, value: JSON.stringify(value) });
  },
};

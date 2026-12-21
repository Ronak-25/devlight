import { call } from './ipc';
import type { ResourceReport } from '../types/ipc';

export const resourcesService = {
  snapshot: (): Promise<ResourceReport> => call('resources_snapshot'),
};

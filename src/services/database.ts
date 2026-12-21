import { call } from './ipc';
import type {
  DbConnectInfo,
  DbConnectionConfig,
  DbListing,
  DbPasswordChange,
  DbQueryOutput,
  DbTools,
  SavedDbConnection,
} from '../types/ipc';

export const databaseService = {
  list: (): Promise<DbListing> => call('db_list'),
  save: (id: number | null, config: DbConnectionConfig, password: DbPasswordChange): Promise<SavedDbConnection> =>
    call('db_save', { id, config, password }),
  remove: (id: number): Promise<null> => call('db_delete', { id }),
  pickSqliteFile: (): Promise<string | null> => call('db_pick_sqlite_file'),
  test: (id: number | null, config: DbConnectionConfig, password: DbPasswordChange): Promise<DbConnectInfo> =>
    call('db_test', { id, config, password }),
  connect: (id: number): Promise<DbConnectInfo> => call('db_connect', { id }),
  disconnect: (id: number): Promise<null> => call('db_disconnect', { id }),
  query: (id: number, script: string, maxRows: number, timeoutSecs: number | null): Promise<DbQueryOutput> =>
    call('db_query', { id, script, maxRows, timeoutSecs }),
  cancel: (id: number): Promise<boolean> => call('db_cancel', { id }),
  tools: (): Promise<DbTools> => call('db_tools'),
};

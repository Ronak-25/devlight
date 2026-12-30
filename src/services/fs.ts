import { call } from './ipc';
import type { DirEntry, ExcelSheet, FileContent, FileStat, LineEnding } from '../types/ipc';

export const fsService = {
  listDir: (path: string): Promise<DirEntry[]> => call('list_dir', { path }),
  read: (path: string): Promise<FileContent> => call('read_text_file', { path }),
  readImage: (path: string): Promise<ArrayBuffer> => call('read_image_file', { path }),
  readExcel: (path: string, sheet: number | null): Promise<ExcelSheet | null> => call('excel_read', { path, sheet }),
  write: (args: {
    path: string;
    content: string;
    lineEnding: LineEnding;
    bom: boolean;
    expectedMtimeMs: number | null;
  }): Promise<FileStat> => call('write_text_file', args),
  stat: (path: string): Promise<FileStat> => call('stat_path', { path }),
  createFile: (parent: string, name: string): Promise<string> => call('create_file', { parent, name }),
  createDir: (parent: string, name: string): Promise<string> => call('create_dir', { parent, name }),
  rename: (path: string, newName: string): Promise<string> => call('rename_path', { path, newName }),
  /** Shows it in the Finder. */
  reveal: (path: string): Promise<null> => call('reveal_path', { path }),
  trash: (path: string): Promise<null> => call('delete_path', { path }),
};

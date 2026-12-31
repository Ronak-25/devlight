import { Channel } from '@tauri-apps/api/core';
import { call } from './ipc';
import type { BusyPort, PortShare, PortShares } from '../types/ipc';

export const toolsService = {
  ports: (): Promise<BusyPort[]> => call('ports_list'),
  /** False: it is still running after a few seconds. */
  stopPort: (port: number, pid: number, force: boolean): Promise<boolean> => call('port_stop', { port, pid, force }),
  shares: (): Promise<PortShares> => call('port_shares'),
  /** `open`: for anyone with the link. Otherwise for devices on the same network. */
  share: (port: number, open: boolean): Promise<PortShare> => call('port_share', { port, public: open }),
  unshare: (port: number, open: boolean): Promise<null> => call('port_unshare', { port, public: open }),
  /** Keeps a pasted picture (base64) beside the document; its path from there. */
  saveImage: (doc: string, data: string): Promise<string> => call('image_save', { doc, data }),
  /** A picture on the web, as a `data:` address. */
  fetchImage: (url: string): Promise<string> => call('image_fetch', { url }),
  /** Files opened from the Finder or a terminal in this project, once. */
  openedFiles: (): Promise<string[]> => call('opened_files'),
  installCommand: (): Promise<string> => call('cli_install'),
  /** Asks where; null: they changed their mind. */
  saveTextAs: (name: string, content: string): Promise<string | null> => call('save_text_as', { name, content }),
  choosePdf: (name: string): Promise<string | null> => call('pdf_choose', { name }),
  writePdf: (): Promise<null> => call('pdf_write'),
};

export const updateService = {
  get: (onProgress: (percent: number) => void): Promise<null> => {
    const channel = new Channel<number>();
    channel.onmessage = onProgress;
    return call('update_get', { onProgress: channel });
  },
  restart: (): Promise<null> => call('update_restart'),
  /** True: it runs from the disk image or the downloads, and can move itself. */
  outOfPlace: (): Promise<boolean> => call('app_place'),
  /** Copies itself to Applications and opens there. */
  move: (): Promise<null> => call('app_move'),
};

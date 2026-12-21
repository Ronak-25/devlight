/**
 * Formats with the Prettier bundled in DevLite (when the project has no Prettier and no language
 * server formats the file). Runs in a worker that starts on the first format and stops after a
 * minute without use, so it costs nothing until used and frees its memory afterwards.
 */
import type { FormatRequest, FormatResponse } from './prettier.worker';
import { bundledParser } from './formatLanguages';

const IDLE_MS = 60_000;
const TIMEOUT_MS = 15_000;

let worker: Worker | null = null;
let idle: ReturnType<typeof setTimeout> | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (t: string) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();

function stop(reason: string): void {
  worker?.terminate();
  worker = null;
  for (const p of pending.values()) {
    clearTimeout(p.timer);
    p.reject(new Error(reason));
  }
  pending.clear();
}

function getWorker(): Worker {
  if (!worker) {
    const w = new Worker(new URL('./prettier.worker.ts', import.meta.url), { type: 'module', name: 'prettier' });
    w.onmessage = (e: MessageEvent<FormatResponse>) => {
      const p = pending.get(e.data.id);
      if (!p) return;
      pending.delete(e.data.id);
      clearTimeout(p.timer);
      if (e.data.ok) p.resolve(e.data.text);
      else p.reject(new Error(e.data.error));
      scheduleIdle();
    };
    w.onerror = (e) => {
      e.preventDefault();
      stop(e.message || 'The formatter stopped unexpectedly.');
    };
    worker = w;
  }
  if (idle) {
    clearTimeout(idle);
    idle = null;
  }
  return worker;
}

function scheduleIdle(): void {
  if (pending.size || !worker) return;
  if (idle) clearTimeout(idle);
  idle = setTimeout(() => {
    idle = null;
    if (!pending.size) stop('idle');
  }, IDLE_MS);
}

export function canFormatBundled(languageId: string): boolean {
  return bundledParser(languageId) !== null;
}

/** The formatted text, or null when the language has no bundled formatter. Throws on syntax errors. */
export function formatBundled(
  text: string,
  languageId: string,
  filepath: string,
  indent: { tabWidth: number; useTabs: boolean },
): Promise<string | null> {
  const parser = bundledParser(languageId);
  if (!parser || typeof Worker === 'undefined') return Promise.resolve(null);
  const id = nextId++;
  const w = getWorker();
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => stop('Formatting took too long and was stopped.'), TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    w.postMessage({ id, text, parser, filepath, ...indent } satisfies FormatRequest);
  });
}

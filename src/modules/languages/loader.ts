import type { LanguageSupport } from '@codemirror/language';
import { languageById } from './registry';

const cache = new Map<string, Promise<LanguageSupport | null>>();

/** Loads (once) the grammar for a language. Resolves to null for plain text. */
export function loadLanguage(id: string): Promise<LanguageSupport | null> {
  const cached = cache.get(id);
  if (cached) return cached;
  const load = languageById(id)?.load;
  const task = load
    ? load().catch((e: unknown) => {
        cache.delete(id); // allow a retry
        throw e;
      })
    : Promise.resolve(null);
  cache.set(id, task);
  return task;
}

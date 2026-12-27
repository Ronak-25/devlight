import { docs } from '../editor/registry';
import { loadLsp } from '../lsp/lspEntry';
import { symbolsOf, type FileSymbol } from './symbols';

/** From the file's language server when it runs and knows them, else from the syntax tree. */
export async function documentSymbols(path: string): Promise<FileSymbol[]> {
  const rec = docs.get(path);
  if (!rec) return [];
  if (rec.config.languageId !== 'markdown') {
    const list = await (await loadLsp()).serverSymbols(path).catch(() => null);
    if (list?.length) return list;
  }
  return symbolsOf(rec.latest);
}

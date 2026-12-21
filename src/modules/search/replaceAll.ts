import type { SearchOptions } from '../../types/ipc';

/**
 * The search as a JavaScript RegExp, for replacing. Mirrors the search options: literal text
 * unless `regex`, whole words with `wholeWord`, case-insensitive unless `caseSensitive`.
 * `^`/`$` match per line, as the search itself is line based. Null when the pattern is invalid.
 */
export function searchRegExp(o: SearchOptions): RegExp | null {
  if (!o.query) return null;
  let source = o.regex ? o.query : o.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (o.wholeWord) source = `\\b(?:${source})\\b`;
  try {
    return new RegExp(source, `gm${o.caseSensitive ? '' : 'i'}u`);
  } catch {
    return null;
  }
}

/** Replaces every match in `text`. With `regex`, `$1`, `$&`… refer to groups (as in VS Code);
 * otherwise the replacement is used literally. Returns the new text and the number replaced. */
export function replaceInText(text: string, re: RegExp, replacement: string, regex: boolean): { text: string; count: number } {
  let count = 0;
  const out = text.replace(re, (...args: unknown[]) => {
    const match = String(args[0]);
    if (match === '') return match; // an empty match (e.g. `^`) is not replaced
    count++;
    if (!regex) return replacement;
    const groups = args.slice(1, -2).map((g) => (g === undefined ? '' : String(g)));
    return replacement.replace(/\$(\$|&|\d{1,2})/g, (_: string, k: string) =>
      k === '$' ? '$' : k === '&' ? match : (groups[Number(k) - 1] ?? `$${k}`),
    );
  });
  return { text: out, count };
}

export interface IndentInfo {
  /** Indentation unit: "\t" or N spaces. */
  unit: string;
  tabSize: number;
}

export const DEFAULT_INDENT: IndentInfo = { unit: '    ', tabSize: 4 };

/**
 * Guesses the indentation of a file from its first lines: tabs vs. spaces, and for spaces the
 * most common indentation step (2, 4 or 8).
 */
export function detectIndent(text: string, maxLines = 2000): IndentInfo {
  let tabLines = 0;
  let spaceLines = 0;
  const steps = new Map<number, number>();
  let prev = 0;
  for (const line of text.split('\n', maxLines)) {
    if (!line.trim()) continue;
    const lead = /^[ \t]*/.exec(line)?.[0] ?? '';
    if (lead.startsWith('\t')) {
      tabLines++;
      continue;
    }
    if (lead.length > 0) spaceLines++;
    const step = Math.abs(lead.length - prev);
    if (step === 2 || step === 4 || step === 8) steps.set(step, (steps.get(step) ?? 0) + 1);
    prev = lead.length;
  }
  if (tabLines > spaceLines) return { unit: '\t', tabSize: 4 };
  if (spaceLines === 0) return DEFAULT_INDENT;
  let best = 4;
  let bestCount = -1;
  for (const step of [2, 4, 8]) {
    const c = steps.get(step) ?? 0;
    if (c > bestCount) {
      best = step;
      bestCount = c;
    }
  }
  return { unit: ' '.repeat(best), tabSize: best };
}

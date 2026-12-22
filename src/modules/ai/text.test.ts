import { describe, expect, it } from 'vitest';
import { diffLines, diffStats, folderKey, foldUnchanged, splitMarkdown, type DiffLine } from './text';

describe('splitMarkdown', () => {
  it('splits prose and fenced code, with the language', () => {
    const s = splitMarkdown('Intro\n\n```ts\nconst a = 1;\n```\nAfter');
    expect(s).toEqual([
      { kind: 'text', text: 'Intro\n' },
      { kind: 'code', lang: 'ts', code: 'const a = 1;', path: null, closed: true },
      { kind: 'text', text: 'After' },
    ]);
  });

  it('takes the file path from the line before the block', () => {
    for (const line of ['`src/app.ts`', '**src/app.ts**:', 'File: src/app.ts', 'src/app.ts:']) {
      const s = splitMarkdown(`${line}\n\`\`\`ts\nx\n\`\`\``);
      expect(s[1]).toMatchObject({ kind: 'code', path: 'src/app.ts' });
    }
  });

  it('does not take a sentence as a path', () => {
    const s = splitMarkdown('Here is the fix for app.ts, as discussed.\n```ts\nx\n```');
    expect(s[1]).toMatchObject({ kind: 'code', path: null });
  });

  it('marks a block still streaming as not closed', () => {
    const s = splitMarkdown('```py\nprint(1)\nprint(2');
    expect(s).toEqual([{ kind: 'code', lang: 'py', code: 'print(1)\nprint(2', path: null, closed: false }]);
  });

  it('keeps shorter fences inside a longer one', () => {
    const s = splitMarkdown('````md\n```js\nx\n```\n````');
    expect(s).toEqual([{ kind: 'code', lang: 'md', code: '```js\nx\n```', path: null, closed: true }]);
  });

  it('handles empty text', () => {
    expect(splitMarkdown('')).toEqual([{ kind: 'text', text: '' }]);
  });
});

const render = (lines: DiffLine[]): string =>
  lines.map((l) => `${l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '}${l.text}`).join('|');

describe('diffLines', () => {
  it('finds changed lines', () => {
    const d = diffLines('a\nb\nc\n', 'a\nB\nc\nd\n');
    expect(d && render(d)).toBe(' a|-b|+B| c|+d');
  });

  it('handles new and emptied files', () => {
    expect(render(diffLines('', 'x\ny')!)).toBe('+x|+y');
    expect(render(diffLines('x\ny\n', '')!)).toBe('-x|-y');
    expect(diffLines('', '')).toEqual([]);
  });

  it('keeps unchanged files unchanged', () => {
    const d = diffLines('a\nb', 'a\nb');
    expect(d && diffStats(d)).toEqual({ added: 0, removed: 0 });
  });

  it('diffs large files with small changes quickly', () => {
    const a = Array.from({ length: 50_000 }, (_, i) => `line ${i}`);
    const b = [...a];
    b[100] = 'changed';
    b.splice(40_000, 1);
    const d = diffLines(a.join('\n'), b.join('\n'))!;
    expect(diffStats(d)).toEqual({ added: 1, removed: 2 });
  });

  it('gives up on huge rewrites instead of running out of memory', () => {
    const a = Array.from({ length: 30_000 }, (_, i) => `a${i}`).join('\n');
    const b = Array.from({ length: 30_000 }, (_, i) => `b${i}`).join('\n');
    expect(diffLines(a, b)).toBeNull();
  });
});

describe('foldUnchanged', () => {
  it('folds long unchanged runs, keeping context', () => {
    const before = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n');
    const after = before.replace('l10', 'X');
    const rows = foldUnchanged(diffLines(before, after)!, 2);
    expect(rows[0]).toEqual({ kind: 'gap', count: 8 });
    expect(rows.filter((r) => r.kind !== 'gap').map((r) => (r as DiffLine).text)).toEqual(['l8', 'l9', 'l10', 'X', 'l11', 'l12']);
    expect(rows[rows.length - 1]).toEqual({ kind: 'gap', count: 7 });
  });
});

describe('folderKey', () => {
  it('is stable, distinct and safe for a storage key', () => {
    expect(folderKey('/Users/me/app')).toBe(folderKey('/Users/me/app'));
    expect(folderKey('/Users/me/app')).not.toBe(folderKey('/Users/me/app2'));
    expect(folderKey('C:\\Users\\Me\\App')).toMatch(/^[a-z0-9]+-[a-z0-9]+$/);
  });
});

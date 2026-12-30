import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { loadLanguage } from '../languages/loader';
import { filterItems } from './PickList';
import { ensureSyntaxTree } from '@codemirror/language';
import { symbolsAround, symbolsOf } from './symbols';

async function list(lang: string, doc: string): Promise<string[]> {
  const support = await loadLanguage(lang);
  const state = EditorState.create({ doc, extensions: support ? [support] : [] });
  return symbolsOf(state).map((s) => `${'  '.repeat(s.depth)}${s.kind} ${s.name}:${s.line}`);
}

describe('symbolsOf', () => {
  it('reads TypeScript', async () => {
    const src = `export const LIMIT = 5;
export function run() {
  const inner = () => 1;
  const plain = 2;
}
export class Box<T> {
  size = 1;
  open(): void {}
}
interface Shape { a: number }
type Id = string;`;
    expect(await list('typescript', src)).toEqual([
      'constant LIMIT:1',
      'function run:2',
      '  function inner:3',
      'class Box:6',
      '  method open:8',
      'interface Shape:10',
      'type Id:11',
    ]);
  });

  it('reads Python and Rust', async () => {
    expect(await list('python', 'class A:\n    def go(self):\n        pass\n\ndef main():\n    pass\n')).toEqual([
      'class A:1',
      '  function go:2',
      'function main:5',
    ]);
    expect(await list('rust', 'struct P;\nimpl P {\n    fn new() -> P { P }\n}\n')).toEqual(['struct P:1', 'impl impl P:2', '  function new:3']);
  });

  it('reads the headings of a Markdown file, not a # in its code', async () => {
    expect(await list('markdown', '## One **bold**\n\ntext\n\n### Two\n\n```sh\n# not one\n```\n')).toEqual(['heading One bold:1', '  heading Two:5']);
  });

  it('is empty for plain text', async () => {
    expect(await list('plaintext', 'function a() {}')).toEqual([]);
  });
});

describe('filterItems', () => {
  const items = ['Close Tab', 'Git: Pull', 'Git: Push', 'Open Folder'].map((name) => ({ key: name, name }));
  it('needs every word and puts the best names first', () => {
    expect(filterItems(items, 'push git', true).map((i) => i.name)).toEqual(['Git: Push']);
    expect(filterItems(items, 'p', true).map((i) => i.name)).toEqual(['Git: Pull', 'Git: Push', 'Open Folder']);
    expect(filterItems(items, '(', true)).toEqual([]);
    expect(filterItems(items, '', true)).toBe(items);
  });
});

describe('symbolsAround', () => {
  /** `|` is the cursor. */
  const around = async (lang: string, marked: string): Promise<string[]> => {
    const at = marked.indexOf('|');
    const support = await loadLanguage(lang);
    const state = EditorState.create({ doc: marked.replace('|', ''), selection: { anchor: at }, extensions: support ? [support] : [] });
    ensureSyntaxTree(state, state.doc.length, 10_000);
    // On a slow machine the state still holds the tree of its first moments: a new one has all of it.
    return symbolsAround(state.update({}).state).map((s) => `${s.kind} ${s.name}:${s.line}`);
  };
  it('names what the cursor is in, outermost first', async () => {
    const src = 'const x = 1;|\nexport class Cart {\n  add(o) {\n    const go = () => {\n      run(#);\n    };\n  }\n}\n';
    expect(await around('typescript', src.replace('|', '').replace('#', '|'))).toEqual(['class Cart:2', 'method add:3', 'function go:4']);
    expect(await around('typescript', src)).toEqual([]);
  });
  it('names the headings above the cursor, not those beside it', async () => {
    const src = '# Top\n\n## One\n\n### Deep\n\n## Two\n\ntext | here\n\n## Three\n';
    expect(await around('markdown', src)).toEqual(['heading Top:1', 'heading Two:7']);
    expect(await around('markdown', 'before |\n\n# Later\n')).toEqual([]);
  });
});

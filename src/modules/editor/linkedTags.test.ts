import { history, undo } from '@codemirror/commands';
import { html } from '@codemirror/lang-html';
import { javascript } from '@codemirror/lang-javascript';
import { ensureSyntaxTree } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { docLanguage } from './docLanguage';
import { linkedTags } from './linkedTags';

/** `|` is the cursor. */
function open(text: string, language: string): EditorState {
  const at = text.indexOf('|');
  const lang = language === 'html' ? html() : javascript({ jsx: true, typescript: true });
  let s = EditorState.create({ doc: text.replace('|', ''), extensions: [lang, docLanguage.of(language), history(), linkedTags()] });
  ensureSyntaxTree(s, s.doc.length, 5000);
  s = s.update({ selection: { anchor: at } }).state;
  return s;
}
const type = (s: EditorState, text: string): EditorState => {
  for (const c of text) s = s.update({ ...s.replaceSelection(c), userEvent: 'input.type' }).state;
  return s;
};
const back = (s: EditorState, n = 1): EditorState => {
  for (; n > 0; n--) {
    const { head } = s.selection.main;
    s = s.update({ changes: { from: head - 1, to: head }, userEvent: 'delete.backward' }).state;
  }
  return s;
};

describe('linked tags', () => {
  it.each([
    ['<div|><p>x</p></div>', 3, 'section', '<section><p>x</p></section>'],
    ['<div class="a">x</div|>', 3, 'main', '<main class="a">x</main>'],
    ['<b|></b>', 1, 'i', '<i></i>'],
    ['<div><div|>a</div></div>', 3, 'p', '<div><p>a</p></div>'],
  ])('html: %s', (text, n, name, out) => expect(type(back(open(text, 'html'), n), name).doc.toString()).toBe(out));
  it('tsx, with and without a part of the name', () => {
    expect(type(back(open('const a = <Card| big>x</Card>;', 'tsx'), 4), 'Box').doc.toString()).toBe('const a = <Box big>x</Box>;');
    expect(type(open('const a = <Card|>x</Card>;', 'tsx'), 'List').doc.toString()).toBe('const a = <CardList>x</CardList>;');
  });
  it('leaves other text, attributes and lone tags', () => {
    expect(type(open('<div>x|</div>', 'html'), 'y').doc.toString()).toBe('<div>xy</div>');
    expect(type(open('<div|>x</div>', 'html'), ' id').doc.toString()).toBe('<div id>x</div>');
    expect(type(open('<br|>', 'html'), 'x').doc.toString()).toBe('<brx>');
  });
  it('undoes both at once', () => {
    let s = type(open('<div|>x</div>', 'html'), 's');
    expect(s.doc.toString()).toBe('<divs>x</divs>');
    undo({ state: s, dispatch: (tr) => void (s = tr.state) });
    expect(s.doc.toString()).toBe('<div>x</div>');
  });
});

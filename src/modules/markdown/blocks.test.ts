import { Blocks } from './blocks';

const page = (html: string): DocumentFragment => {
  const t = document.createElement('template');
  t.innerHTML = html;
  return t.content;
};
const doc = (...parts: string[]): string => parts.map((p, i) => `<span data-line="${i * 2}"></span>\n${p}\n`).join('');

describe('Blocks', () => {
  let root: HTMLElement;
  let blocks: Blocks;
  let changed: string[];
  const show = (html: string): void => {
    blocks.show(page(html), (f) => {
      changed = [...f.children].filter((c) => c.tagName !== 'SPAN').map((c) => c.outerHTML);
    });
  };

  beforeEach(() => {
    root = document.createElement('div');
    blocks = new Blocks(root);
  });

  it('replaces only the block that changed', () => {
    show(doc('<p>a</p>', '<p>b</p>', '<p>c</p>'));
    expect(changed).toHaveLength(3);
    const [a, , c] = root.querySelectorAll('p');
    show(doc('<p>a</p>', '<p>B</p>', '<p>c</p>'));
    expect(changed).toEqual(['<p>B</p>']);
    const now = root.querySelectorAll('p');
    expect(now[0]).toBe(a);
    expect(now[2]).toBe(c);
    expect(root.innerHTML).toBe(doc('<p>a</p>', '<p>B</p>', '<p>c</p>'));
  });

  it('keeps blocks below an inserted or removed one, with their new line numbers', () => {
    show(doc('<p>a</p>', '<p>b</p>'));
    const b = root.querySelectorAll('p')[1];
    for (const parts of [['<p>a</p>', '<p>new</p>', '<p>b</p>'], ['<p>b</p>'], ['<p>b</p>', '<p>b</p>'], []]) {
      show(doc(...parts));
      expect(root.innerHTML).toBe(doc(...parts));
      if (parts.length === 3) expect(root.querySelectorAll('p')[2]).toBe(b);
    }
  });

  it('keeps a block that was worked on after it was shown', () => {
    show(doc('<pre><code>x</code></pre>', '<p>b</p>'));
    const figure = document.createElement('figure');
    root.querySelector('pre')?.replaceWith(figure);
    show(doc('<pre><code>x</code></pre>', '<p>c</p>'));
    expect(root.querySelector('figure')).toBe(figure);
    expect(changed).toEqual(['<p>c</p>']);
  });

  it('starts over when the page is not what it left, and never remembers a huge block', () => {
    show(doc('<p>a</p>'));
    root.append('extra');
    show(doc('<p>a</p>'));
    expect(root.innerHTML).toBe(doc('<p>a</p>'));
    const big = `<p>${'x'.repeat(30_000)}</p>`;
    show(doc(big));
    show(doc(big));
    expect(changed).toEqual([big]);
  });
});

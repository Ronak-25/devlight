import { describe, expect, it } from 'vitest';
import { changesIn, mergePages } from './mergePages';

function page(html: string): DocumentFragment {
  const t = document.createElement('template');
  t.innerHTML = html;
  return t.content;
}
function merged(a: string, b: string): { html: string; stops: number } {
  const p = mergePages(page(a), page(b));
  const out = document.createElement('div');
  out.append(p);
  const html = out.innerHTML;
  return { html, stops: changesIn(out).length };
}

describe('mergePages', () => {
  it('leaves an unchanged page as it is, whatever its line numbers', () => {
    const r = merged('<span data-line="1"></span><h1>A</h1><p>one</p>', '<span data-line="4"></span><h1>A</h1><p>one</p>');
    expect(r).toEqual({ html: '<h1>A</h1><p>one</p>', stops: 0 });
  });

  it('marks the words that changed, and keeps the rest', () => {
    const r = merged('<p>Pay within thirty days of the invoice.</p>', '<p>Pay within sixty days of the invoice.</p>');
    expect(r.html).toBe('<p>Pay within <del class="md-del">thirty</del><ins class="md-ins">sixty</ins> days of the invoice.</p>');
    expect(r.stops).toBe(1);
  });

  it('marks changed formatting inside a paragraph', () => {
    const r = merged('<p>Use the <code>stage</code> field for this.</p>', '<p>Use the <code>status</code> field for this.</p>');
    expect(r.html).toBe(
      '<p>Use the <del class="md-del"><code>stage</code></del><ins class="md-ins"><code>status</code></ins> field for this.</p>',
    );
  });

  it('shows added and removed paragraphs whole, in their place', () => {
    const r = merged('<p>first thing</p><p>gone entirely now</p><p>last thing</p>', '<p>first thing</p><p>last thing</p><p>brand new words</p>');
    expect(r.html).toBe('<p>first thing</p><p class="md-removed">gone entirely now</p><p>last thing</p><p class="md-added">brand new words</p>');
    expect(r.stops).toBe(2);
  });

  it('compares lists and tables by item, row and cell', () => {
    const list = merged('<ul>\n<li>one apple</li>\n<li>two</li>\n</ul>', '<ul>\n<li>one pear</li>\n<li>two</li>\n<li>three</li>\n</ul>');
    expect(list.html).toBe(
      '<ul><li>one <del class="md-del">apple</del><ins class="md-ins">pear</ins></li><li>two</li><li class="md-added">three</li></ul>',
    );
    const row = (a: string, b: string): string => `<tr><td>${a}</td><td>${b}</td></tr>`;
    const table = (...rows: string[]): string => `<table><tbody>${rows.join('')}</tbody></table>`;
    const t = merged(table(row('id', 'uuid'), row('name', 'text')), table(row('id', 'bigint'), row('name', 'text'), row('age', 'int')));
    expect(t.html).toBe(
      '<table><tbody><tr><td>id</td><td><del class="md-del">uuid</del><ins class="md-ins">bigint</ins></td></tr>' +
        '<tr><td>name</td><td>text</td></tr><tr class="md-added"><td>age</td><td>int</td></tr></tbody></table>',
    );
  });

  it('compares code by line and does not lose any', () => {
    const r = merged('<pre><code class="language-ts">a = 1\nb = 2\nc = 3\n</code></pre>', '<pre><code class="language-ts">a = 1\nb = 5\nc = 3\n</code></pre>');
    expect(r.html).toBe(
      '<pre data-lang="typescript"><code class="">a = 1\n<del class="md-del md-line">b = 2\n</del><ins class="md-ins md-line">b = 5\n</ins>c = 3\n</code></pre>',
    );
  });

  it('shows both drawings of a changed diagram, boxed so the marks outlive the viewer', () => {
    const d = (s: string): string => `<pre><code class="language-mermaid">${s}</code></pre>`;
    const r = merged(d('graph TD; A--&gt;B'), d('graph TD; A--&gt;C'));
    expect(r.html).toContain('<div class="md-removed"><pre><code class="language-mermaid">graph TD; A--&gt;B');
    expect(r.html).toContain('<div class="md-added"><pre><code class="language-mermaid">graph TD; A--&gt;C');
    expect(r.stops).toBe(1);
  });

  it('keeps one box for a task that was ticked', () => {
    const box = (on: string): string => `<ul><li><input type="checkbox" disabled=""${on}> Pack the order</li></ul>`;
    const r = merged(box(''), box(' checked=""'));
    expect(r.html).toBe('<ul><li><input type="checkbox" disabled="" checked="" class="md-ins"> Pack the order</li></ul>');
    expect(r.stops).toBe(1);
  });

  it('never repeats an id, so links go to the new heading', () => {
    const r = merged('<h2 id="md-old">Totally different</h2>', '<h2 id="md-new">Something else here</h2>');
    expect(r.html).toBe('<h2 class="md-removed">Totally different</h2><h2 id="md-new" class="md-added">Something else here</h2>');
  });

  it('gives back the new page once the marks are taken off, and the old one likewise', () => {
    const wordsOf = (seed: number): string => Array.from({ length: 12 }, (_, i) => 'abcdefgh'[(seed * 7 + i * i * seed) % 8]).join(' ');
    for (let seed = 1; seed < 60; seed++) {
      const make = (k: number): string =>
        Array.from({ length: 8 }, (_, i) => ((i + k) % 3 ? `<p>${wordsOf(i + (i % 4 ? 0 : k))}</p>` : `<ul><li>${wordsOf(i)}</li><li>${wordsOf(i + k)} <b>${k % 5}</b></li></ul>`)).join('');
      const a = make(seed);
      const b = make(seed + 1 + (seed % 4));
      const side = (gone: string, kept: string): string => {
        const out = document.createElement('div');
        out.append(mergePages(page(a), page(b)));
        for (const el of out.querySelectorAll(gone)) el.remove();
        for (const el of out.querySelectorAll(kept)) el.replaceWith(...el.childNodes);
        return (out.textContent ?? '').replace(/\s+/g, '');
      };
      const plain = (h: string): string => (page(h).textContent ?? '').replace(/\s+/g, '');
      expect(side('.md-del, .md-removed', 'ins.md-ins')).toBe(plain(b));
      expect(side('.md-ins, .md-added', 'del.md-del')).toBe(plain(a));
    }
  });
});

import { findText, MATCH_LIMIT } from './findText';
import { currentHeading, readHeadings, sameHeadings } from './headings';

const page = (html: string): HTMLElement => {
  const el = document.createElement('div');
  el.innerHTML = html;
  return el;
};
const found = (html: string, query: string, matchCase = false): string[] =>
  findText(page(html), query, matchCase).map((m) => {
    const r = document.createRange();
    r.setStart(m.startContainer, m.startOffset);
    r.setEnd(m.endContainer, m.endOffset);
    return r.toString();
  });

describe('findText', () => {
  it('reads across bold, links and code colours, and over source line breaks', () => {
    expect(found('<p>one <strong>big</strong> <a href="#">table</a> one</p>', 'big table')).toEqual(['big table']);
    expect(found('<pre><code><span>pro</span><span>gram</span>_id</code></pre>', 'program_id')).toEqual(['program_id']);
    expect(found('<p>two\nwords, two<br>words</p>', 'two words')).toHaveLength(2);
  });

  it('does not run from one block into the next', () => {
    expect(found('<p>end</p><p>start</p>', 'end start')).toEqual([]);
    expect(found('<table><tr><td>a</td><td>b</td></tr></table>', 'ab')).toEqual([]);
    expect(found('<ul><li>x<ul><li>y</li></ul>z</li></ul>', 'xz')).toEqual([]);
  });

  it('ignores case unless asked, and takes the query literally', () => {
    expect(found('<p>Data data</p>', 'DATA')).toEqual(['Data', 'data']);
    expect(found('<p>Data data</p>', 'data', true)).toEqual(['data']);
    expect(found('<p>a.b axb (c) $5</p>', 'a.b')).toEqual(['a.b']);
    expect(found('<p>a.b axb (c) $5</p>', '(c) $5')).toEqual(['(c) $5']);
    expect(found('<p>İstanbul data</p>', 'data')).toEqual(['data']);
  });

  it('leaves out diagrams and buttons, finds nothing for nothing, and stops at a limit', () => {
    expect(found('<figure class="md-diagram"><p>user</p></figure><button>user</button><p>user</p>', 'user')).toHaveLength(1);
    expect(found('<p>a</p>', '  ')).toEqual([]);
    expect(found(`<p>${'a'.repeat(3000)}</p>`, 'a')).toHaveLength(MATCH_LIMIT);
  });
});

describe('headings', () => {
  const html = '<h1 id="md-a">A <em>b</em>\n c</h1><h3 id="md-x">X</h3><h2>no id</h2><h2 id="md-z"></h2>';

  it('lists the headings that can be jumped to', () => {
    const list = readHeadings(page(html));
    expect(list).toEqual([
      { id: 'md-a', level: 1, text: 'A b c' },
      { id: 'md-x', level: 3, text: 'X' },
      { id: 'md-z', level: 2, text: 'Untitled' },
    ]);
    expect(sameHeadings(list, readHeadings(page(html)))).toBe(true);
    expect(sameHeadings(list, readHeadings(page(html.replace('X', 'Y'))))).toBe(false);
  });

  it('knows which section is being read', () => {
    const el = page('<h1 id="md-0"></h1><h1 id="md-1"></h1><h1 id="md-2"></h1><h1 id="md-3"></h1>');
    const at = (tops: number[]): number => {
      [...el.children].forEach((c, i) => (c.getBoundingClientRect = () => ({ top: tops[i] }) as DOMRect));
      return currentHeading(el, readHeadings(el));
    };
    expect(at([100, 200, 300, 400])).toBe(-1);
    expect(at([-50, 10, 300, 400])).toBe(1);
    expect(at([-400, -300, -200, -100])).toBe(3);
  });
});

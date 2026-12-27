import { describe, expect, it } from 'vitest';
import { cssAbbreviation, expandCss, expandMarkup, markupAbbreviation } from './emmet';

const html = (a: string): string | undefined => expandMarkup(a)?.replace(/\$\{\}$/, '').replaceAll('${}', '|');

describe('markup', () => {
  it.each([
    ['div.card>p', '<div class="card">\n\t<p>|</p>\n</div>'],
    ['.box#main', '<div id="main" class="box">|</div>'],
    ['ul>li.item$*3', '<ul>\n\t<li class="item1">|</li>\n\t<li class="item2">|</li>\n\t<li class="item3">|</li>\n</ul>'],
    ['ul>.x$$@3*2', '<ul>\n\t<li class="x03">|</li>\n\t<li class="x04">|</li>\n</ul>'],
    ['h1{Hi {x}}+p', '<h1>Hi \\{x\\}</h1>\n<p>|</p>'],
    ['a[href=/x title="Go on"]{Go}', '<a href="/x" title="Go on">Go</a>'],
    ['div>(header>h1)+main', '<div>\n\t<header>\n\t\t<h1>|</h1>\n\t</header>\n\t<main>|</main>\n</div>'],
    ['div>p>b^span', '<div>\n\t<p><b>|</b></p>\n\t<span>|</span>\n</div>'],
    ['img', '<img src="|" alt="|">'],
    ['input:email', '<input type="email">'],
    ['table>tr*2>td', '<table>\n\t<tr>\n\t\t<td>|</td>\n\t</tr>\n\t<tr>\n\t\t<td>|</td>\n\t</tr>\n</table>'],
  ])('%s', (abbr, out) => expect(html(abbr)).toBe(out));

  it('writes JSX', () => {
    expect(expandMarkup('div.a>label+img', { jsx: true })).toBe('<div className="a"><label htmlFor="${}">${}</label><img src="${}" alt="${}" /></div>${}');
    expect(expandMarkup('Card.big>p', { jsx: true })).toBe('<Card className="big">\n\t<p>${}</p>\n</Card>${}');
  });

  it('finds where the abbreviation starts', () => {
    expect(markupAbbreviation('  <div>ul>li')).toBe('ul>li');
    expect(markupAbbreviation('return (div.card>p')).toBe('div.card>p');
    expect(markupAbbreviation('text a[title="x y"]')).toBe('a[title="x y"]');
    for (const word of ['hello', 'some words', 'div>', 'a.', '', '<div class="x">', 'user.name', '3*4']) expect(markupAbbreviation(word), word).toBeNull();
    expect(expandMarkup('div>(p')).toBeNull();
    expect(expandMarkup('div*99999>p*200>b')).toBeNull();
  });
});

describe('CSS', () => {
  it.each([
    ['m10', 'margin: 10px;'],
    ['p10-20', 'padding: 10px 20px;'],
    ['mt-5', 'margin-top: -5px;'],
    ['m0-auto', 'margin: 0 auto;'],
    ['w100p', 'width: 100%;'],
    ['fz1.5r', 'font-size: 1.5rem;'],
    ['lh1.4', 'line-height: 1.4;'],
    ['c#3', 'color: #333;'],
    ['bgc#fafafa', 'background-color: #fafafa;'],
    ['df', 'display: flex;'],
    ['jcsb!', 'justify-content: space-between !important;'],
    ['bgc', 'background-color: ${};'],
  ])('%s', (abbr, out) => {
    expect(cssAbbreviation(`  ${abbr}`)).toBe(abbr);
    expect(expandCss(abbr)).toBe(out);
  });
  it('leaves other words alone', () => {
    for (const w of ['color', 'margin', 'body', 'red']) expect(expandCss(w), w).toBeNull();
    expect(cssAbbreviation('color: r')).toBeNull();
    expect(cssAbbreviation('a { m10')).toBe('m10');
  });
});

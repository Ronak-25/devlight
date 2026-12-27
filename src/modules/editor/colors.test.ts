import { describe, expect, it } from 'vitest';
import { colorsIn, toHex, writeLike } from './colors';

const css = (l: string): string[] => colorsIn(l, true).map((c) => c.text);
const html = (l: string): string[] => colorsIn(l, false).map((c) => c.text);

describe('colours', () => {
  it.each([
    ['  color: #fff;', ['#fff']],
    ['.a { color: #1e88e5; border: 1px solid rgba(0, 0, 0, 0.5) }', ['#1e88e5', 'rgba(0, 0, 0, 0.5)']],
    ['$brand: #ABCDEF80;', ['#ABCDEF80']],
    ['  background: linear-gradient(red, hsl(210 50% 40%));', ['red', 'hsl(210 50% 40%)']],
    ['  border: 1px solid tomato;', ['tomato']],
    ['  border: 1px solid #ccc;', ['#ccc']],
    ['  filter: url(icons.svg#fade);', []],
    ['#add { margin: 0 }', []],
    ['#add,', []],
    ['.red { margin: 0 }', []],
    ['a:hover, .red {', []],
    ['  color: #12345;', []],
    ['  --red: 1px;', []],
    ['  color: var(--red);', []],
    ['  // use: red here', []],
  ])('in styles: %s', (line, out) => expect(css(line)).toEqual(out));
  it.each([
    ['<p style="color: red; background: #fafafa">', ['red', '#fafafa']],
    ['<a href="#add">a red car</a>', []],
    ['<meta name="theme-color" content="#0a84ff">', ['#0a84ff']],
  ])('in pages: %s', (line, out) => expect(html(line)).toEqual(out));

  it('reads them all as hex', () => {
    expect(['#abc', '#aabbcc80', 'Red', 'rgb(255, 128, 0)', 'rgb(100% 0% 0%)', 'hsl(120, 100%, 25%)'].map(toHex)).toEqual(['#aabbcc', '#aabbcc', '#ff0000', '#ff8000', '#ff0000', '#008000']);
    expect(toHex('rgb(var(--x))')).toBeNull();
  });
  it('writes as the old one was', () => {
    expect(writeLike('#ABC', '#112233')).toBe('#112233');
    expect(writeLike('#AABBCC80', '#1122ff')).toBe('#1122FF80');
    expect(writeLike('rgba(0, 0, 0, 0.5)', '#ff8000')).toBe('rgba(255, 128, 0, 0.5)');
    expect(writeLike('rgb(0 0 0 / 50%)', '#ff8000')).toBe('rgb(255 128 0 / 50%)');
    expect(writeLike('hsl(1, 2%, 3%)', '#008000')).toBe('hsl(120, 100%, 25%)');
    expect(writeLike('red', '#008000')).toBe('#008000');
  });
});

import type { CSSProperties } from 'react';
import type { ExcelLook } from '../../types/ipc';

type Rgb = [r: number, g: number, b: number];

const rgbOf = (hex: string): Rgb => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
const hexOf = (c: Rgb): string => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

function light(c: Rgb): number {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [x, y] = [light(rgbOf(a)), light(rgbOf(b))];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const mix = (a: Rgb, b: Rgb, part: number): Rgb => [0, 1, 2].map((i) => a[i]! * (1 - part) + b[i]! * part) as Rgb;

/** The dark theme's `--bg`. */
const NIGHT = '#1d2025';
const INK = '#1a1d21';
const CHALK = '#f1f3f6';

/** A pale fill, made for white paper, as a deep one of the same colour. */
function fillAtNight(hex: string): string {
  const c = rgbOf(hex);
  const [max, min] = [Math.max(...c), Math.min(...c)];
  if ((max + min) / 2 < 150) return hex;
  // What is not grey in it, brought up to full strength, over the dark paper.
  const spread = max - min;
  const pure: Rgb = spread < 6 ? [190, 196, 205] : (c.map((v) => ((v - min) / spread) * 255) as Rgb);
  return hexOf(mix(rgbOf(NIGHT), pure, spread < 6 ? 0.04 + (255 - max) / 500 : 0.16 + Math.min(0.2, spread / 800)));
}

/** A colour of text that can be read on `paper`, as close to the file's as that allows. */
function readable(hex: string, paper: string): string {
  const to = rgbOf(light(rgbOf(paper)) > 0.3 ? INK : CHALK);
  for (let part = 0; part < 1; part += 0.1) {
    const c = hexOf(mix(rgbOf(hex), to, part));
    if (contrast(c, paper) >= 4.5) return c;
  }
  return hexOf(to);
}

/** The colours of a cell: the file's own in the light theme, fitted to the dark one. */
export function colorsOf(look: ExcelLook, dark: boolean): { fill: string | null; color: string | null } {
  const white = look.fill === '#ffffff';
  // White paper is the page itself; it only hides the grid.
  const fill = !look.fill ? null : white ? 'var(--bg)' : dark ? fillAtNight(look.fill) : look.fill;
  let paper = !look.fill || white ? (dark ? NIGHT : '#ffffff') : fill!;
  if (look.color) {
    if (!dark) return { fill, color: look.color };
    // Light text on a middling fill: the fill gives way, so that the text stays light.
    if (fill && !white && light(rgbOf(look.color)) > light(rgbOf(paper))) for (let i = 0; i < 8 && contrast(CHALK, paper) < 4.6; i++) paper = hexOf(mix(rgbOf(paper), rgbOf(NIGHT), 0.12));
    return { fill: fill && !white ? paper : fill, color: readable(look.color, paper) };
  }
  if (!look.fill || white) return { fill, color: null };
  return { fill, color: contrast(INK, paper) >= contrast(CHALK, paper) ? INK : CHALK };
}

/** A border made for white paper, as strong on the dark one: pale lines stay faint. */
function edgeAtNight(hex: string): string {
  const c = rgbOf(hex);
  const strength = 0.14 + (1 - light(c)) * 0.4;
  const spread = Math.max(...c) - Math.min(...c);
  return hexOf(mix(rgbOf(NIGHT), spread < 40 ? rgbOf(CHALK) : mix(c, rgbOf(CHALK), 0.35), spread < 40 ? strength : strength + 0.25));
}

/** The normal size of text, in pixels at 100%. Excel's own font is narrower than ours. */
export const TEXT = 12.5;
/** How much larger than in Excel columns and rows are, for the same reason. */
export const ROOM = 1.1;

export const fontPx = (look: ExcelLook): number => (look.size ? Math.min(72, (look.size / 110) * TEXT) : TEXT);

export function styleOf(look: ExcelLook, dark: boolean, zoom: number): CSSProperties {
  const { fill, color } = colorsOf(look, dark);
  const css: CSSProperties = {};
  if (fill) css.background = fill;
  if (color) css.color = color;
  if (look.bold) css.fontWeight = 650;
  if (look.italic) css.fontStyle = 'italic';
  if (look.underline || look.strike) css.textDecoration = [look.underline ? 'underline' : '', look.strike ? 'line-through' : ''].join(' ').trim();
  if (look.size) css.fontSize = fontPx(look) * zoom;
  if (look.across) css.textAlign = look.across;
  if (look.down) css.alignItems = look.down === 'top' ? 'flex-start' : 'safe center';
  if (look.indent) css[look.across === 'right' ? 'paddingRight' : 'paddingLeft'] = (5 + look.indent * 9) * zoom;
  const sides = ['borderTop', 'borderRight', 'borderBottom', 'borderLeft'] as const;
  look.edges?.forEach((edge, i) => {
    if (edge) css[sides[i]!] = `${edge.width}px ${edge.line} ${edge.color ? (dark ? edgeAtNight(edge.color) : edge.color) : 'var(--sheet-edge)'}`;
  });
  return css;
}

let pen: CanvasRenderingContext2D | null | undefined;
let family = '';

/** The width of a line of text at 100%, in pixels. */
export function widthOf(text: string, look: ExcelLook): number {
  if (pen === undefined) {
    pen = document.createElement('canvas').getContext('2d');
    family = getComputedStyle(document.body).fontFamily || 'sans-serif';
  }
  const size = fontPx(look);
  // (Without a canvas, in tests: an average letter.)
  if (!pen) return text.length * size * 0.56;
  const font = `${look.bold ? 650 : 400} ${size}px ${family}`;
  if (pen.font !== font) pen.font = font;
  return pen.measureText(text).width;
}

/** The height a wrapped text needs in a column of `width` pixels, at 100%. */
export function heightOf(text: string, look: ExcelLook, width: number): number {
  const room = Math.max(12, width - 12 - (look.indent ?? 0) * 9);
  let lines = 0;
  for (const part of text.split('\n')) {
    const all = widthOf(part, look);
    // Lines end at words, so a little of each stays empty.
    lines += all <= room ? 1 : Math.ceil((all / room) * 1.06);
  }
  return lines * fontPx(look) * 1.35 + 5;
}

// Loaded on demand with the first terminal: xterm.js and its CSS are a separate chunk.
import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';

export interface XtermInstance {
  term: Terminal;
  fit: FitAddon;
  /** Persistent host element; moved in and out of the panel so hidden terminals keep state. */
  element: HTMLDivElement;
}

export const SCROLLBACK_LINES = 5000;

function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

// The 16 terminal colours for each theme: soft on dark, deep on white, all easy to read there
// (xterm's defaults are made for black: yellow and the bright colours vanish on white).
const DARK_ANSI: ITheme = {
  black: '#45494f',
  red: '#f47067',
  green: '#6bc46d',
  yellow: '#daaa3f',
  blue: '#6cb6ff',
  magenta: '#dcbdfb',
  cyan: '#56d4dd',
  white: '#d4d7dc',
  brightBlack: '#8b939e',
  brightRed: '#ff938a',
  brightGreen: '#8ddb8c',
  brightYellow: '#eac55f',
  brightBlue: '#96d0ff',
  brightMagenta: '#e8d2ff',
  brightCyan: '#8be5ec',
  brightWhite: '#ffffff',
};
const LIGHT_ANSI: ITheme = {
  black: '#24292f',
  red: '#c4232c',
  green: '#14733a',
  yellow: '#8a5a00',
  blue: '#0757ba',
  magenta: '#7a3fc4',
  cyan: '#11707e',
  white: '#57606a',
  brightBlack: '#6a737d',
  brightRed: '#a51d25',
  brightGreen: '#0f6130',
  brightYellow: '#734a00',
  brightBlue: '#06459a',
  brightMagenta: '#6130a5',
  brightCyan: '#0d5c68',
  brightWhite: '#1f2328',
};

export function currentTheme(): ITheme {
  const bg = cssVar('--bg');
  const fg = cssVar('--fg');
  const light = document.documentElement.dataset['theme'] === 'light';
  return {
    ...(light ? LIGHT_ANSI : DARK_ANSI),
    background: bg,
    foreground: fg,
    cursor: cssVar('--accent-text') || fg,
    cursorAccent: bg,
    selectionBackground: cssVar('--editor-selection'),
  };
}

export function createXterm(fontSize: number): XtermInstance {
  const element = document.createElement('div');
  element.className = 'terminal-host';
  const term = new Terminal({
    scrollback: SCROLLBACK_LINES,
    // The system's own coding font (SF Mono on a Mac), with room between the lines.
    fontFamily: `ui-monospace, ${cssVar('--font-mono') || 'Menlo, monospace'}`,
    fontSize,
    lineHeight: 1.15, // more would tear the lines programs draw boxes with
    // Programs pick colours for a dark background: nudged where they would be hard to read on ours.
    minimumContrastRatio: 4.5,
    cursorStyle: 'bar',
    cursorWidth: 2,
    cursorInactiveStyle: 'outline',
    cursorBlink: false, // a blinking cursor repaints twice a second even when idle
    allowProposedApi: false,
    macOptionIsMeta: false,
    theme: currentTheme(),
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(element);
  return { term, fit, element };
}

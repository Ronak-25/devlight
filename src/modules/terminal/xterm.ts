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

// xterm's default ANSI colours are made for dark backgrounds (yellow and the bright colours
// vanish on white), so the light theme gets its own deeper set. Dark keeps xterm's defaults.
const LIGHT_ANSI: ITheme = {
  black: '#1f2328',
  red: '#cf222e',
  green: '#116329',
  yellow: '#9a6700',
  blue: '#0550ae',
  magenta: '#8250df',
  cyan: '#1b7c83',
  white: '#6e7781',
  brightBlack: '#57606a',
  brightRed: '#a40e26',
  brightGreen: '#1a7f37',
  brightYellow: '#7d4e00',
  brightBlue: '#0969da',
  brightMagenta: '#6639ba',
  brightCyan: '#3192aa',
  brightWhite: '#8c959f',
};

export function currentTheme(): ITheme {
  const bg = cssVar('--bg');
  const fg = cssVar('--fg');
  const light = document.documentElement.dataset['theme'] === 'light';
  return {
    ...(light ? LIGHT_ANSI : {}),
    background: bg,
    foreground: fg,
    cursor: fg,
    cursorAccent: bg,
    selectionBackground: cssVar('--editor-selection'),
  };
}

export function createXterm(fontSize: number): XtermInstance {
  const element = document.createElement('div');
  element.className = 'terminal-host';
  const term = new Terminal({
    scrollback: SCROLLBACK_LINES,
    fontFamily: cssVar('--font-mono') || 'Menlo, monospace',
    fontSize,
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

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

// The 16 terminal colours of VS Code's integrated terminal, for each theme (xterm's defaults are
// made for dark backgrounds: yellow and the bright colours vanish on white).
const DARK_ANSI: ITheme = {
  black: '#000000',
  red: '#cd3131',
  green: '#0dbc79',
  yellow: '#e5e510',
  blue: '#2472c8',
  magenta: '#bc3fbc',
  cyan: '#11a8cd',
  white: '#e5e5e5',
  brightBlack: '#666666',
  brightRed: '#f14c4c',
  brightGreen: '#23d18b',
  brightYellow: '#f5f543',
  brightBlue: '#3b8eea',
  brightMagenta: '#d670d6',
  brightCyan: '#29b8db',
  brightWhite: '#e5e5e5',
};
const LIGHT_ANSI: ITheme = {
  black: '#000000',
  red: '#cd3131',
  green: '#107c10',
  yellow: '#949800',
  blue: '#0451a5',
  magenta: '#bc05bc',
  cyan: '#0598bc',
  white: '#555555',
  brightBlack: '#666666',
  brightRed: '#cd3131',
  brightGreen: '#14ce14',
  brightYellow: '#b5ba00',
  brightBlue: '#0451a5',
  brightMagenta: '#bc05bc',
  brightCyan: '#0598bc',
  brightWhite: '#a5a5a5',
};

export function currentTheme(): ITheme {
  const bg = cssVar('--bg');
  const fg = cssVar('--fg');
  const light = document.documentElement.dataset['theme'] === 'light';
  return {
    ...(light ? LIGHT_ANSI : DARK_ANSI),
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

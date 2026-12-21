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

export function currentTheme(): ITheme {
  const bg = cssVar('--bg');
  const fg = cssVar('--fg');
  return {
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

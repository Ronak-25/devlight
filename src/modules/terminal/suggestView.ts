import type { Terminal } from '@xterm/xterm';
import { terminalService } from '../../services/terminal';
import { useSettingsStore } from '../settings/settingsStore';
import { mayKeep, parseSaid, suggest, type Suggestion } from './suggest';

/** Commands used before, newest first: from the shell's history, then what is run here. */
let used: string[] | null = null;
let tasks: string[] = [];

function load(): void {
  if (!used) {
    used = [];
    void terminalService.history().then(
      (h) => (used = [...new Set([...(used ?? []), ...h])]),
      () => undefined,
    );
  }
  void terminalService.tasks(null).then(
    (t) => (tasks = t.map((x) => x.command)),
    () => undefined,
  );
}

function remember(command: string): void {
  const text = command.trimEnd();
  if (mayKeep(text)) used = [text, ...(used ?? []).filter((c) => c !== text)];
}

const div = (className: string): HTMLDivElement => {
  const el = document.createElement('div');
  el.className = className;
  return el;
};

/**
 * Suggestions in a terminal: the rest of the best one after the cursor (→ takes it), and a list
 * (↓ goes into it). Every other key goes to the shell as always, Enter and Tab too.
 */
export class Suggestions {
  private readonly ghost = div('term-ghost');
  private readonly list = div('term-suggest');
  private typed = '';
  private items: Suggestion[] = [];
  private chosen = -1;
  /** Closed with Esc, until the next prompt. */
  private closed = false;
  private rendered: { dispose(): void } | null = null;
  private late = 0;
  private spacing: { font: string; px: number } | null = null;

  constructor(
    private readonly term: Terminal,
    private readonly host: HTMLElement,
    id: string,
    private readonly write: (text: string) => void,
  ) {
    load();
    this.ghost.setAttribute('aria-hidden', 'true');
    this.list.setAttribute('role', 'listbox');
    this.list.setAttribute('aria-label', 'Suggested commands');
    // The keyboard stays in the terminal.
    this.list.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const i = [...this.list.children].indexOf((e.target as Element).closest('.term-suggest__item')!);
      if (i >= 0) this.take(i);
    });
    term.parser.registerOscHandler(6973, (data) => {
      const said = parseSaid(data, id);
      if (said) this.hear(said);
      return true;
    });
    host.addEventListener('focusout', () => this.hide());
  }

  private hear({ done, text }: { done: boolean; text: string }): void {
    if (done) {
      remember(text);
      this.closed = false;
    }
    if (text === '') this.closed = false;
    if (done || this.closed || !text || !useSettingsStore.getState().suggestCommands) {
      this.hide();
      return;
    }
    this.typed = text;
    this.items = suggest(text, used ?? [], tasks);
    this.chosen = -1;
    if (this.items.length === 0) {
      this.hide();
      return;
    }
    // The shell says it before it draws it: where the cursor is, is known when that is on the screen.
    this.ghost.remove();
    this.rendered ??= this.term.onRender(() => this.place());
    window.clearTimeout(this.late);
    this.late = window.setTimeout(() => this.place(), 60);
  }

  hide(): void {
    this.items = [];
    this.rendered?.dispose();
    this.rendered = null;
    window.clearTimeout(this.late);
    this.ghost.remove();
    this.list.remove();
  }

  private place(): void {
    const { term, host } = this;
    const buffer = term.buffer.active;
    const screen = host.querySelector('.xterm-screen');
    const best = this.items[0];
    const row = buffer.getLine(buffer.baseY + buffer.cursorY);
    const before = buffer.cursorX > 0 ? row?.getCell(buffer.cursorX - 1)?.getChars() || ' ' : null;
    const last = this.typed.slice(-1);
    // Not while a program has the screen, the user has scrolled up, or the text is not drawn yet.
    const ready = best && screen && buffer.type === 'normal' && buffer.viewportY === buffer.baseY && host.contains(document.activeElement) && (before === null || before === last || last > '\x7f');
    if (!ready) {
      this.ghost.remove();
      this.list.remove();
      return;
    }
    const s = screen.getBoundingClientRect();
    const h = host.getBoundingClientRect();
    const cell = { w: s.width / term.cols, h: s.height / term.rows };
    const x = s.left - h.left + buffer.cursorX * cell.w;
    const y = s.top - h.top + buffer.cursorY * cell.h;

    const { ghost, list } = this;
    const rest = best.text.slice(this.typed.trimStart().length);
    ghost.textContent = rest;
    ghost.style.cssText = `left:${x}px;top:${y}px;max-width:${Math.max(0, (term.cols - buffer.cursorX) * cell.w)}px;height:${cell.h}px;line-height:${cell.h}px;font-size:${term.options.fontSize}px`;
    ghost.style.fontFamily = term.options.fontFamily ?? '';
    if (!ghost.isConnected) host.append(ghost);
    const font = `${term.options.fontSize}/${cell.w}`;
    if (this.spacing?.font !== font) {
      ghost.textContent = 'mmmmmmmmmm';
      ghost.style.maxWidth = 'none';
      this.spacing = { font, px: cell.w - ghost.getBoundingClientRect().width / 10 };
      ghost.textContent = rest;
      ghost.style.maxWidth = `${Math.max(0, (term.cols - buffer.cursorX) * cell.w)}px`;
    }
    ghost.style.letterSpacing = `${this.spacing.px}px`;

    if (this.typed.trim().length < 2 || this.items.length < 2) {
      list.remove();
      return;
    }
    this.fill();
    if (!list.isConnected) host.append(list);
    // Below the line if it fits there, else on the side with more room.
    const below = h.height - y - cell.h - 6;
    const under = below >= list.scrollHeight + 2 || below >= y;
    list.style.maxHeight = `${Math.max(56, (under ? below : y) - 6)}px`;
    list.style.top = under ? `${y + cell.h + 4}px` : 'auto';
    list.style.bottom = under ? 'auto' : `${h.height - y + 4}px`;
    const from = x - this.typed.length * cell.w - 10;
    list.style.left = `${Math.max(0, Math.min(from, h.width - list.offsetWidth - 8))}px`;
  }

  private fill(): void {
    const typed = this.typed.trimStart();
    this.list.replaceChildren(
      ...this.items.map((item, i) => {
        const el = div(`term-suggest__item ${i === this.chosen ? 'is-on' : ''}`);
        el.setAttribute('role', 'option');
        el.setAttribute('aria-selected', String(i === this.chosen));
        el.title = item.text;
        const name = document.createElement('span');
        const start = document.createElement('b');
        start.textContent = typed;
        name.append(start, item.text.slice(typed.length));
        const note = document.createElement('small');
        note.textContent = item.note;
        el.append(name, note);
        return el;
      }),
    );
    this.list.children[this.chosen]?.scrollIntoView({ block: 'nearest' });
  }

  private take(i: number): void {
    const rest = this.items[i]?.text.slice(this.typed.trimStart().length);
    this.hide();
    if (rest) this.write(rest);
  }

  /** Whether a key was for the suggestions, and not for the shell. */
  key(e: KeyboardEvent): boolean {
    if (e.type !== 'keydown' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.isComposing) return false;
    const listed = this.list.isConnected;
    if (e.key === 'ArrowRight' && this.ghost.isConnected) {
      this.take(Math.max(0, this.chosen));
      return true;
    }
    if (!listed) return false;
    const n = this.items.length;
    if (e.key === 'ArrowDown') this.chosen = (this.chosen + 1) % n;
    else if (e.key === 'ArrowUp' && this.chosen >= 0) this.chosen -= 1;
    else if (e.key === 'Enter' && this.chosen >= 0) {
      this.take(this.chosen);
      return true;
    } else if (e.key === 'Escape') {
      this.closed = true;
      this.hide();
      return true;
    } else return false;
    this.fill();
    return true;
  }
}

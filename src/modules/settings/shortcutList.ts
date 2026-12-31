/** Every shortcut, as the Keyboard Shortcuts page shows it. A test holds it against App.tsx. */
export type Shortcut = readonly [what: string, keys: string, ...more: string[]];

export const SHORTCUTS: ReadonlyArray<readonly [group: string, list: readonly Shortcut[]]> = [
  ['Everywhere', [
    ['Run any command', 'Mod+Shift+P'],
    ['Go to file', 'Mod+P'],
    ['Search in files', 'Mod+Shift+F'],
    ['Settings', 'Mod+,'],
    ['Open folder', 'Mod+O'],
    ['New window', 'Mod+Shift+N'],
    ['Next or previous project', 'Mod+Alt+ArrowRight', 'Mod+Alt+ArrowLeft'],
    ['Close project', 'Mod+Shift+W'],
    ['Zoom in or out', 'Mod+=', 'Mod+-'],
    ['Back to 100%', 'Mod+0'],
  ]],
  ['Panels', [
    ['Show or hide the sidebar', 'Mod+B'],
    ['Show or hide the bottom panel', 'Mod+J'],
    ['Show or hide the side panel', 'Mod+Alt+B'],
    ['Source Control', 'Ctrl+Shift+G'],
    ['Claude chat', 'Mod+L'],
    ['Send the selection or file to Claude Code', 'Mod+Alt+L'],
  ]],
  ['Files and tabs', [
    ['New file', 'Mod+N'],
    ['Save', 'Mod+S'],
    ['Save all', 'Mod+Alt+S'],
    ['Close tab', 'Mod+W'],
    ['Close other tabs', 'Mod+Alt+T'],
    ['Open the last closed tab again', 'Mod+Shift+T'],
    ['Next or previous tab', 'Ctrl+Tab', 'Ctrl+Shift+Tab'],
    ['Go back or forward', 'Ctrl+-', 'Ctrl+Shift+_'],
    ['Split the editor', 'Mod+\\'],
    ['Left or right editor', 'Mod+1', 'Mod+2'],
  ]],
  ['Editing', [
    ['Find, or find and replace', 'Mod+F', 'Mod+Alt+F'],
    ['Next match', 'Mod+G'],
    ['Comment or uncomment', 'Mod+/'],
    ['Move the line', 'Alt+ArrowUp', 'Alt+ArrowDown'],
    ['Copy the line', 'Shift+Alt+ArrowUp', 'Shift+Alt+ArrowDown'],
    ['Delete the line', 'Mod+Shift+K'],
    ['Select the next same word', 'Mod+D'],
    ['Fold or unfold', 'Mod+Alt+[', 'Mod+Alt+]'],
    ['Wrap long lines', 'Alt+z'],
    ['Format document', 'Shift+Alt+F'],
    ['Edit with Claude', 'Mod+K'],
  ]],
  ['Code', [
    ['Go to symbol in file', 'Mod+Shift+O'],
    ['Go to definition', 'F12'],
    ['Find references', 'Shift+F12'],
    ['Rename symbol', 'F2'],
    ['Quick fix', 'Mod+.'],
    ['Suggest', 'Ctrl+Space'],
    ['Bookmark this line', 'Mod+Alt+K'],
    ['Next bookmark', 'Mod+Alt+J'],
  ]],
  ['Terminal', [
    ['Open the terminal', 'Ctrl+`'],
    ['Split the terminal', 'Mod+\\'],
    ['Find in the terminal', 'Mod+F'],
    ['Take the suggested command', 'ArrowRight'],
    ['Go into the list of suggestions', 'ArrowDown'],
  ]],
  ['Debugging', [
    ['Start or continue', 'F5'],
    ['Stop', 'Shift+F5'],
    ['Breakpoint on this line', 'F9'],
    ['Step over', 'F10'],
    ['Step in or out', 'F11', 'Shift+F11'],
  ]],
  ['Markdown, Git and databases', [
    ['Preview or source', 'Mod+Shift+V'],
    ['Commit, or run the query', 'Mod+Enter'],
    ['Run the selection on the database', 'Mod+Shift+Enter'],
  ]],
];

const MAC: Record<string, string> = { Mod: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧' };
const NAMES: Record<string, string> = { ' ': 'Space', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Enter: '⏎', z: 'Z', _: '-' };

/** "Mod+Shift+P" as its keys: ⇧ ⌘ P on a Mac (in Apple's order), Ctrl Shift P elsewhere. */
export function keysOf(shortcut: string, mac: boolean): string[] {
  const parts = shortcut.split('+');
  const key = parts.pop()!;
  const order = mac ? ['Ctrl', 'Alt', 'Shift', 'Mod'] : ['Mod', 'Ctrl', 'Alt', 'Shift'];
  const mods = order.filter((m) => parts.includes(m)).map((m) => (mac ? MAC[m]! : m === 'Mod' ? 'Ctrl' : m));
  return [...mods, NAMES[key] ?? key];
}

/** By what it does, or by its keys: "⌘P", "cmd p" and "shift" find it too. */
export function findShortcuts(query: string, mac: boolean, now: (usual: string) => string = (k) => k): typeof SHORTCUTS {
  const words = query.toLowerCase().replace(/[+⌘⌥⌃⇧]/g, (c) => (c === '+' ? ' ' : `${c} `)).split(/\s+/).filter(Boolean);
  if (words.length === 0) return SHORTCUTS;
  const spoken: Record<string, string> = { '⌘': 'cmd command', '⌥': 'option alt', '⌃': 'ctrl control', '⇧': 'shift', Ctrl: 'control' };
  return SHORTCUTS.flatMap(([group, list]) => {
    const some = list.filter(([what, ...keys]) => {
      const caps = keys.flatMap((k) => keysOf(now(k), mac));
      const exact = new Set(caps.flatMap((k) => [k, ...(spoken[k]?.split(' ') ?? [])]).map((k) => k.toLowerCase()));
      const text = `${group} ${what}`.toLowerCase();
      return words.every((w) => exact.has(w) || (w.length > 1 && text.includes(w)));
    });
    return some.length > 0 ? [[group, some] as const] : [];
  });
}

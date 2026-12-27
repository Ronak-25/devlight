/** While the program is stopped: the value of the name under the mouse. */
import type { EditorState, Extension } from '@codemirror/state';
import { hoverTooltip } from '@codemirror/view';

let value: ((expression: string) => Promise<string | null>) | null = null;
/** Set while something is being debugged; without it nothing is asked. */
export const setHoverValue = (f: typeof value): void => void (value = f);

/** The name at `pos` with what it is a part of: `a.b` on b, `a` on a. */
export function nameAt(state: EditorState, pos: number): { from: number; to: number; text: string } | null {
  const line = state.doc.lineAt(pos);
  for (const m of line.text.matchAll(/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/g)) {
    const from = line.from + m.index;
    if (pos < from || pos > from + m[0].length) continue;
    const rest = m[0].indexOf('.', pos - from);
    const text = rest < 0 ? m[0] : m[0].slice(0, rest);
    return { from: from + text.lastIndexOf('.') + 1, to: from + text.length, text };
  }
  return null;
}

export const debugHover = (): Extension =>
  hoverTooltip(
    async (view, pos) => {
      const at = value ? nameAt(view.state, pos) : null;
      const got = at && value ? await value(at.text) : null;
      if (!at || got === null) return null;
      return {
        pos: at.from,
        end: at.to,
        above: true,
        create: () => {
          const dom = document.createElement('div');
          dom.className = 'cm-debugValue';
          dom.textContent = got.length > 2000 ? `${got.slice(0, 2000)}…` : got;
          return { dom };
        },
      };
    },
    { hoverTime: 300 },
  );

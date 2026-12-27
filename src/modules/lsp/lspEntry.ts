/**
 * Eager, tiny entry for language-server support. The client, CodeMirror features and
 * @codemirror/lint live in a separate chunk that loads when the first document is opened.
 * Events that arrive while it loads are queued and replayed in order.
 */
import { onDocEvent, type DocEvent } from '../editor/registry';

type Actions = typeof import('./lspActions');

let mod: Actions | null = null;
let loading: Promise<Actions> | null = null;
const queue: DocEvent[] = [];

export function loadLsp(): Promise<Actions> {
  loading ??= import('./lspActions').then((m) => {
    mod = m;
    for (const e of queue.splice(0)) m.handleDocEvent(e);
    return m;
  });
  return loading;
}

let initialized = false;

export function initLsp(): void {
  if (initialized) return;
  initialized = true;
  onDocEvent((e) => {
    if (mod) {
      mod.handleDocEvent(e);
      return;
    }
    queue.push(e);
    void loadLsp();
  });
}

/** Something about the name at the cursor, from the command palette. */
export async function onSymbol(what: 'goToDefinition' | 'findReferences' | 'renameSymbol' | 'quickFix'): Promise<void> {
  await (await loadLsp()).onActiveView(what);
}

/** Format Document on the focused editor (loads the language-server chunk if needed). */
export async function formatDocument(): Promise<void> {
  await (await loadLsp()).formatActive();
}

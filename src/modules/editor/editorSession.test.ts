import { vi } from 'vitest';

const store = vi.hoisted(() => new Map<string, unknown>());
const missing = vi.hoisted(() => new Set<string>());
vi.mock('../../services/kv', () => ({
  kv: {
    // The backend's rule (commands/settings.rs): a path in a key is refused.
    get: (k: string) => (/^session\.[\w.-]+$/.test(k) ? Promise.resolve(store.get(k)) : Promise.reject(new Error(`invalid key ${k}`))),
    set: (k: string, v: unknown) => {
      if (!/^session\.[\w.-]+$/.test(k)) return Promise.reject(new Error(`invalid key ${k}`));
      store.set(k, structuredClone(v));
      return Promise.resolve();
    },
  },
}));
vi.mock('../../services/fs', () => ({
  fsService: {
    read: (path: string) =>
      missing.has(path)
        ? Promise.reject({ kind: 'NotFound', message: 'gone' })
        : Promise.resolve({ path, content: 'x', readonly: false, lineEnding: 'lf', bom: false, mtimeMs: 1, size: 1 }),
  },
}));

const slow = vi.hoisted(() => ({ wait: Promise.resolve() as Promise<unknown> }));
vi.mock('../../app/tabSleep', () => ({ wake: () => slow.wait.then(() => false) }));

import { useWorkspaceStore } from '../../stores/workspace';
import { loadEditor, openFile } from './editorApi';
import { flushEditorSession, holdEditorSession, startEditorSession } from './editorSession';
import { useEditorStore } from './editorStore';

const A = { id: 7, root: '/work/my app', name: 'my app' };
const B = { id: 8, root: '/work/other', name: 'other' };
let stop = (): void => undefined;
const tabs = (): string[] => useEditorStore.getState().panes[0]?.tabs ?? [];

/** As after DevLite starts again: an empty editor, then the project opens. */
async function restart(project: typeof A): Promise<void> {
  stop();
  useWorkspaceStore.setState({ current: null });
  (await loadEditor()).resetEditor();
  stop = startEditorSession();
  useWorkspaceStore.setState({ current: project });
}

beforeEach(async () => {
  store.clear();
  missing.clear();
  slow.wait = Promise.resolve();
  holdEditorSession(false);
  await restart(A);
  await vi.waitFor(() => undefined);
  await new Promise((r) => setTimeout(r, 20));
});
afterEach(() => stop());

it('reopens a project with its files and the one in front', async () => {
  await openFile(`${A.root}/a.ts`, { focus: false });
  await openFile(`${A.root}/b.ts`, { focus: false });
  await openFile(`${A.root}/a.ts`, { focus: false });
  await vi.waitFor(() => expect(store.get('session.files.7')).toMatchObject({ active: `${A.root}/a.ts` }));
  await restart(A);
  await vi.waitFor(() => expect(useEditorStore.getState().panes[0]).toEqual({ tabs: [`${A.root}/a.ts`, `${A.root}/b.ts`], active: `${A.root}/a.ts` }));
});

it('remembers a file opened while the project is still coming back', async () => {
  slow.wait = new Promise((r) => setTimeout(r, 150));
  await restart(B);
  await openFile(`${B.root}/quick.ts`, { focus: false });
  await vi.waitFor(() => expect(store.get('session.files.8')).toMatchObject({ files: [`${B.root}/quick.ts`] }), 3000);
});

it('keeps projects apart and skips files that are gone', async () => {
  await openFile(`${A.root}/a.ts`, { focus: false });
  await openFile(`${A.root}/b.ts`, { focus: false });
  flushEditorSession();
  missing.add(`${A.root}/a.ts`);
  await restart(B);
  await new Promise((r) => setTimeout(r, 500));
  expect(tabs()).toEqual([]);
  await restart(A);
  await vi.waitFor(() => expect(tabs()).toEqual([`${A.root}/b.ts`]));
});

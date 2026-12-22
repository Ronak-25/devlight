import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { EditorState } from '@codemirror/state';

const rendered: string[] = [];
const opened: string[] = [];
const external: string[] = [];

vi.mock('../../services/markdown', () => ({
  markdownService: {
    render: vi.fn(async (text: string) => {
      rendered.push(text);
      return {
        html:
          `<span data-line="0"></span><h1 id="md-top">Top</h1>` +
          `<p><img src="https://tracker.example/p.png" alt="pixel"><img src="data:image/png;base64,AA==" alt="ok"></p>` +
          `<p><a href="https://example.com">ext</a> <a href="../other.md#x">rel</a> <a href="#top">anchor</a> <a href="../../outside.md">out</a></p>` +
          `<pre><code class="language-ts">let a = 1;\n</code></pre><pre><code>plain\n</code></pre>`,
        renderMs: 1,
      };
    }),
    openExternal: vi.fn(async (url: string) => {
      external.push(url);
      return null;
    }),
  },
}));
vi.mock('../editor/editorActions', () => ({
  openFile: vi.fn(async (p: string) => {
    opened.push(p);
  }),
}));
vi.mock('./codeHighlight', () => ({ highlightCodeBlocks: vi.fn(async () => undefined) }));

import MarkdownPreview from './MarkdownPreview';
import { useEditorStore } from '../editor/editorStore';
import { docs, emitDocChange } from '../editor/registry';
import { useWorkspaceStore } from '../../stores/workspace';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PATH = '/ws/docs/readme.md';
let root: Root;
let host: HTMLDivElement;

function setDoc(text: string, languageId = 'markdown'): void {
  const state = EditorState.create({ doc: text });
  docs.set(PATH, { path: PATH, saved: state.doc, latest: state, states: new Map() } as never);
  useEditorStore.setState({
    panes: [{ tabs: [PATH], active: PATH }],
    focused: 0,
    meta: { [PATH]: { path: PATH, languageId, languageName: languageId, large: false } as never },
  });
}

beforeEach(async () => {
  rendered.length = 0;
  opened.length = 0;
  external.length = 0;
  useWorkspaceStore.setState({ current: { id: 1, root: '/ws', name: 'ws' } });
  setDoc('# Top');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<MarkdownPreview />));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  docs.clear();
});

const click = (text: string): void => {
  const a = [...host.querySelectorAll('a')].find((x) => x.textContent === text)!;
  act(() => a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
};

describe('MarkdownPreview', () => {
  it('renders the document and replaces non-local images with a note', () => {
    expect(rendered).toEqual(['# Top']);
    expect(host.querySelector('h1')?.textContent).toBe('Top');
    const imgs = host.querySelectorAll('img');
    expect(imgs).toHaveLength(1);
    expect(imgs[0]?.getAttribute('src')).toMatch(/^data:image\/png/);
    expect(host.querySelector('.md-image-blocked')?.textContent).toBe('[image: pixel]');
  });

  it('opens external links in the browser and relative links in the editor, inside the workspace only', () => {
    click('ext');
    expect(external).toEqual(['https://example.com']);
    click('rel');
    expect(opened).toEqual(['/ws/other.md']);
    click('out');
    expect(opened).toEqual(['/ws/other.md']);
  });

  it('re-renders after an edit (debounced)', async () => {
    vi.useFakeTimers();
    try {
      setDoc('# Changed');
      emitDocChange(PATH);
      emitDocChange(PATH);
      expect(rendered).toHaveLength(1);
      await act(async () => {
        vi.advanceTimersByTime(400);
      });
      expect(rendered).toEqual(['# Top', '# Changed']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('labels code blocks, copies their code, and links headings', async () => {
    const pres = host.querySelectorAll('pre');
    expect(pres[0]?.dataset['lang']).toBe('typescript');
    expect(pres[1]?.dataset['lang']).toBeUndefined();
    const writes: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (t: string) => void writes.push(t) },
    });
    const btn = pres[0]?.querySelector<HTMLButtonElement>('button.md-copy');
    expect(btn?.getAttribute('aria-label')).toBe('Copy code');
    await act(async () => {
      btn?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    });
    expect(writes).toEqual(['let a = 1;\n']);
    expect(btn?.textContent).toBe('Copied');
    expect(btn?.classList.contains('is-copied')).toBe(true);
    // The heading keeps its text; its link points at its own id.
    const anchor = host.querySelector<HTMLAnchorElement>('h1 > a.md-anchor');
    expect(anchor?.getAttribute('href')).toBe('#top');
    expect(host.querySelector('h1')?.textContent).toBe('Top');
    act(() => anchor?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
    expect(host.querySelector('h1')?.classList.contains('is-target')).toBe(true);
  });

  it('shows a hint for non-Markdown files', async () => {
    setDoc('x', 'python');
    await act(async () => root.render(<MarkdownPreview />));
    expect(host.textContent).toContain('has no preview');
  });
});

const drawn: string[] = [];
vi.mock('mermaid', () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn(async (id: string, text: string) => {
      if (text.includes('broken')) throw new Error('Error at line 2: bad `arrow`\nmore');
      drawn.push(text);
      return { svg: `<svg id="${id}" viewBox="0 0 400 200" style="--c: red; max-width: 400px"><text>${text}</text></svg>` };
    }),
  },
}));

import { Diagrams, diagramLabel } from './diagrams';

const yes = (): boolean => true;
let el: HTMLDivElement;
let diagrams: Diagrams;

const block = (src: string): string => `<pre><code class="language-mermaid">${src}</code></pre>`;
const figure = (i = 0): HTMLElement => el.querySelectorAll<HTMLElement>('.md-diagram')[i]!;
const tool = (name: string): HTMLButtonElement => figure().querySelector<HTMLButtonElement>(`.md-diagram__btn--${name}`)!;
async function show(html: string): Promise<void> {
  el.innerHTML = html;
  diagrams.mount();
  await diagrams.draw(yes);
}

beforeEach(() => {
  drawn.length = 0;
  document.documentElement.dataset['theme'] = 'light';
  el = document.createElement('div');
  document.body.append(el);
  diagrams = new Diagrams(el);
});
afterEach(() => {
  diagrams.destroy();
  el.remove();
});

describe('diagrams', () => {
  it('names the kind of diagram, past front matter, directives and comments', () => {
    expect(diagramLabel('erDiagram\n a ||--o{ b : has')).toBe('ER diagram');
    expect(diagramLabel('---\ntitle: x\n---\n%%{init: {}}%%\n%% note\n graph TD\n A-->B')).toBe('Flowchart');
    expect(diagramLabel('something new')).toBe('Diagram');
  });

  it('draws mermaid blocks and leaves other code alone', async () => {
    await show(`${block('erDiagram one')}<pre><code class="language-ts">let a;</code></pre>`);
    expect(el.querySelectorAll('.md-diagram')).toHaveLength(1);
    expect(figure().querySelector('.md-diagram__label')?.textContent).toBe('ER diagram');
    const svg = figure().querySelector('svg')!;
    expect(svg.getAttribute('width')).toBe('400');
    // The inline style carries the diagram's colours: only the size limit goes.
    expect(svg.getAttribute('style')).toContain('--c: red');
    expect(svg.style.maxWidth).toBe('none');
    expect(figure().querySelector('pre code')?.textContent).toBe('erDiagram one');
  });

  it('draws each diagram once per theme', async () => {
    await show(block('graph two'));
    await show(block('graph two'));
    expect(drawn).toEqual(['graph two']);
    document.documentElement.dataset['theme'] = 'dark';
    await diagrams.draw(yes);
    expect(drawn).toEqual(['graph two', 'graph two']);
  });

  it('shows what is wrong, with the source, and still draws the others', async () => {
    await show(block('graph broken') + block('graph three'));
    expect(figure(0).classList.contains('is-error')).toBe(true);
    expect(figure(0).querySelector('.md-diagram__note')?.textContent).toBe('This diagram could not be drawn. Error at line 2: bad arrow');
    expect(figure(1).querySelector('svg')).not.toBeNull();
  });

  it('keeps the last drawing while an edited diagram is drawn again', async () => {
    await show(block('graph four'));
    el.innerHTML = block('graph four and more');
    diagrams.mount();
    expect(figure().querySelector('svg')?.textContent).toBe('graph four');
    await diagrams.draw(yes);
    expect(figure().querySelector('svg')?.textContent).toBe('graph four and more');
  });

  it('switches between the diagram and its source', async () => {
    await show(block('graph five'));
    tool('code').click();
    expect(figure().classList.contains('is-code')).toBe(true);
    expect(tool('code').getAttribute('aria-label')).toBe('Show the diagram');
    tool('code').click();
    expect(figure().classList.contains('is-code')).toBe(false);
  });

  it('drops a drawing that finished after the document moved on', async () => {
    el.innerHTML = block('graph six');
    diagrams.mount();
    await diagrams.draw(() => false);
    expect(figure().querySelector('svg')).toBeNull();
  });
});

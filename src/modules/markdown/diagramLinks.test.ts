import { boxAt, findBoxes, hasLinks, listBoxes, mark } from './diagramLinks';
import { DiagramView } from './diagramView';

const line = (a: string, b: string, i: number): string => `<g class="edge" data-id="e${i}" data-ast="e:${a}>${b}"><path/></g>`;
const label = (i: number): string => `<g class="edgeLabel" data-id="e${i}"><text>l${i}</text></g>`;
const box = (n: string): string => `<g class="node" data-id="${n}" data-ast="n:${n}"><g data-ast="a:${n}.id"><text>${n}.id</text></g></g>`;
/** USER → ORDER → ITEM ← PRODUCT, and ORDER → ORDER. */
const SVG = `<svg viewBox="0 0 400 200">${line('USER', 'ORDER', 0)}${line('ORDER', 'ITEM', 1)}${line('PRODUCT', 'ITEM', 2)}${line('ORDER', 'ORDER', 3)}${[0, 1, 2, 3].map(label).join('')}${['USER', 'ORDER', 'ITEM', 'PRODUCT', 'ORDER_LOG'].map(box).join('')}</svg>`;

let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
});
afterEach(() => host.remove());

const lit = (): string[] => [...host.querySelectorAll('.is-lit')].map((e) => e.getAttribute('data-ast') ?? `label ${e.getAttribute('data-id')}`);
const picked = (): string[] => [...host.querySelectorAll('.is-picked')].map((e) => e.getAttribute('data-id') ?? '');

describe('diagram links', () => {
  it('marks a table, its lines, their labels and the tables at the other ends', () => {
    host.innerHTML = SVG;
    const svg = host.querySelector('svg')!;
    expect(mark(svg, 'ORDER')).toBe(true);
    expect(lit()).toEqual(['e:USER>ORDER', 'e:ORDER>ITEM', 'e:ORDER>ORDER', 'label e0', 'label e1', 'label e3', 'n:USER', 'n:ORDER', 'n:ITEM']);
    expect(picked()).toEqual(['ORDER']);
    mark(svg, 'PRODUCT');
    expect(lit()).toEqual(['e:PRODUCT>ITEM', 'label e2', 'n:ITEM', 'n:PRODUCT']);
    // One that is joined to nothing stands alone.
    mark(svg, 'ORDER_LOG');
    expect(lit()).toEqual(['n:ORDER_LOG']);
    expect(mark(svg, 'GONE')).toBe(false);
    expect(svg.classList.contains('is-focused')).toBe(false);
    expect(lit()).toEqual([]);
  });

  it('finds the table from any of its rows, and knows a drawing without lines', () => {
    host.innerHTML = SVG;
    expect(boxAt(host.querySelector('[data-ast="a:ITEM.id"] text'))).toBe('ITEM');
    expect(boxAt(host.querySelector('.edgeLabel text'))).toBeNull();
    expect(hasLinks(host)).toBe(true);
    host.innerHTML = '<svg><path/></svg>';
    expect(hasLinks(host)).toBe(false);
  });
});

describe('finding a table', () => {
  const boxOf = (name: string, inner: string): string => `<g data-ast="n:${name}">${inner}</g>`;

  it('lists tables by what is written on them, not their columns', () => {
    host.innerHTML = `<svg>${boxOf('USER', '<g data-ast="a:USER.id"><text>id</text></g><text>USER</text>')}${boxOf('A', '<text><tspan><tspan>Enter</tspan><tspan>name</tspan></tspan></text>')}${boxOf('C', '<text>«interface»</text><text class="title">Shape</text>')}${boxOf('start', '<circle/>')}</svg>`;
    expect(listBoxes(host.querySelector('svg')!)).toEqual([
      { name: 'A', label: 'Enter name' },
      { name: 'C', label: 'Shape' },
      { name: 'USER', label: 'USER' },
    ]);
  });

  it('matches with spaces for underscores, best first', () => {
    const boxes = ['application_answers', 'program_applications', 'programs'].map((n) => ({ name: n, label: n }));
    const names = (q: string): string[] => findBoxes(boxes, q).map((b) => b.name);
    expect(names('Program App')).toEqual(['program_applications']);
    expect(names('app')).toEqual(['application_answers', 'program_applications']);
    expect(names('')).toHaveLength(3);
    expect(names('zzz')).toEqual([]);
  });
});

describe('picking a table in the viewer', () => {
  let view: DiagramView;
  const port = (): HTMLElement => host.querySelector<HTMLElement>('.md-diagram__viewport')!;
  const click = (el: Element, detail = 1): void => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail }));
  const row = (n: string): Element => host.querySelector(`[data-ast="a:${n}.id"] text`)!;
  const point = (type: string, x: number): void => {
    const e = new MouseEvent(type, { bubbles: true, clientX: x, clientY: 0, button: 0 });
    port().dispatchEvent(Object.assign(e, { pointerId: 1 }));
  };

  beforeEach(() => {
    host.innerHTML = '<pre><code>src</code></pre>';
    view = new DiagramView('src', host.querySelector('pre')!, host);
    view.setSvg(SVG, 'ER diagram');
    port().setPointerCapture = () => undefined;
  });
  afterEach(() => view.destroy());

  it('picks on click, and lets go on empty space or Esc', () => {
    click(row('USER'));
    expect(picked()).toEqual(['USER']);
    click(row('ITEM'));
    expect(picked()).toEqual(['ITEM']);
    click(port());
    expect(picked()).toEqual([]);
    click(row('USER'));
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    port().dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(picked()).toEqual([]);
  });

  it('leaves the pick alone while dragging and double-clicking', () => {
    click(row('USER'));
    point('pointerdown', 0);
    point('pointermove', 40);
    point('pointerup', 40);
    click(port());
    expect(picked()).toEqual(['USER']);
    click(port(), 2);
    expect(picked()).toEqual(['USER']);
    // The next press is a plain click again.
    point('pointerdown', 0);
    point('pointerup', 0);
    click(port());
    expect(picked()).toEqual([]);
  });

  it('finds a table by name with the keyboard, and closes with Esc', () => {
    const labelled = SVG.replace(/data-ast="n:(\w+)">/g, '$&<text>$1</text>');
    view.setSvg(labelled, 'ER diagram');
    const key = (el: Element, init: KeyboardEventInit): void => void el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
    key(port(), { key: 'f', code: 'KeyF', metaKey: true });
    const input = host.querySelector<HTMLInputElement>('.md-diagram__search input')!;
    expect(input.placeholder).toBe('Find a table (5)');
    input.value = 'order';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    expect([...host.querySelectorAll('[role="option"]')].map((o) => o.textContent)).toEqual(['ORDER', 'ORDER_LOG']);
    key(input, { key: 'ArrowDown' });
    key(input, { key: 'Enter' });
    expect(picked()).toEqual(['ORDER_LOG']);
    key(input, { key: 'Escape' });
    expect(host.querySelector('.md-diagram__search')).toBeNull();
    // Still shown: Esc only closed the field.
    expect(picked()).toEqual(['ORDER_LOG']);
  });

  it('keeps the pick when the diagram is drawn again, if the table is still there', () => {
    click(row('USER'));
    view.setSvg(SVG, 'ER diagram');
    expect(picked()).toEqual(['USER']);
    view.setSvg(SVG.replaceAll('USER', 'PERSON'), 'ER diagram');
    expect(picked()).toEqual([]);
  });
});

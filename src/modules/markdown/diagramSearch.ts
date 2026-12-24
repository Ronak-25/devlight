import { findBoxes, type Box } from './diagramLinks';

/** Finds a table (or any box) of a diagram by name: a field with the names that match under it. */
export class DiagramSearch {
  readonly dom = document.createElement('div');
  private readonly input = document.createElement('input');
  private readonly list = document.createElement('div');
  private shown: Box[] = [];
  private at = 0;

  constructor(
    private readonly boxes: readonly Box[],
    noun: string,
    private readonly onPick: (name: string) => void,
    private readonly onClose: () => void,
  ) {
    this.dom.className = 'md-diagram__search';
    this.dom.setAttribute('role', 'search');
    this.input.type = 'text';
    this.input.placeholder = `Find a ${noun} (${boxes.length})`;
    this.input.spellcheck = false;
    this.input.autocomplete = 'off';
    this.input.setAttribute('aria-label', `Find a ${noun}`);
    this.input.setAttribute('role', 'combobox');
    this.input.setAttribute('aria-expanded', 'true');
    this.input.addEventListener('input', () => {
      this.at = 0;
      this.show();
    });
    this.list.className = 'md-diagram__found';
    this.list.setAttribute('role', 'listbox');
    this.list.addEventListener('mousedown', (e) => e.preventDefault()); // keep the caret in the field
    this.list.addEventListener('click', (e) => {
      const item = (e.target as Element).closest('[role="option"]');
      if (item) this.pick([...this.list.children].indexOf(item));
    });
    this.dom.append(this.input, this.list);
    this.dom.addEventListener('keydown', (e) => this.onKey(e));
    this.show();
  }

  focus(): void {
    this.input.focus({ preventScroll: true });
    this.input.select();
  }

  private pick(i: number): void {
    const box = this.shown[i];
    if (!box) return;
    this.at = i;
    this.mark();
    this.onPick(box.name);
  }

  private onKey(e: KeyboardEvent): void {
    const n = this.shown.length;
    if (e.key === 'Escape') this.onClose();
    else if (e.key === 'Enter') this.pick(this.at);
    else if (n > 0 && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      this.at = (this.at + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
      this.mark();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  }

  private show(): void {
    this.shown = findBoxes(this.boxes, this.input.value);
    this.list.replaceChildren(
      ...this.shown.map((b) => {
        const item = document.createElement('div');
        item.className = 'md-diagram__match';
        item.setAttribute('role', 'option');
        item.textContent = b.label;
        item.title = b.label;
        return item;
      }),
    );
    if (this.shown.length === 0) {
      const none = document.createElement('p');
      none.textContent = 'Nothing with that name.';
      this.list.append(none);
    }
    this.mark();
  }

  private mark(): void {
    [...this.list.children].forEach((c, i) => {
      if (c.getAttribute('role') !== 'option') return;
      c.setAttribute('aria-selected', String(i === this.at));
      if (i !== this.at || !(c instanceof HTMLElement)) return;
      if (c.offsetTop < this.list.scrollTop) this.list.scrollTop = c.offsetTop;
      else if (c.offsetTop + c.offsetHeight > this.list.scrollTop + this.list.clientHeight) {
        this.list.scrollTop = c.offsetTop + c.offsetHeight - this.list.clientHeight;
      }
    });
  }
}

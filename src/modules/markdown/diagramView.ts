import { boxAt, boxElement, hasLinks, listBoxes, mark } from './diagramLinks';
import { DiagramSearch } from './diagramSearch';
import { centreOn, clampPan, fit, viewportHeight, zoomAt, type Placement, type Size } from './diagramGeometry';

/** WebKit's trackpad pinch (WKWebView sends these instead of Ctrl+wheel). */
interface GestureEvent extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}

const STEP = 1.3;
/** Scale at which a diagram's 14px text is comfortable to read. */
const READABLE = 0.8;
const ANIMATE_MS = 180;
const PAN_KEYS: Record<string, [number, number]> = {
  ArrowLeft: [60, 0],
  ArrowRight: [-60, 0],
  ArrowUp: [0, 60],
  ArrowDown: [0, -60],
};

const reducedMotion = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

function button(name: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `md-diagram__btn md-diagram__btn--${name}`;
  b.title = title;
  b.setAttribute('aria-label', title);
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick();
  });
  return b;
}

/**
 * A drawn diagram in the preview: fitted to the pane, with zoom (buttons, pinch, ⌘+wheel,
 * double-click), drag to move, a click on a box to follow its lines, a large view and the source. A plain wheel is left alone, so the
 * page scrolls past a diagram as past any other block.
 */
export class DiagramView {
  readonly figure = document.createElement('figure');
  private readonly label = document.createElement('span');
  private readonly viewport = document.createElement('div');
  private readonly canvas = document.createElement('div');
  private readonly note = document.createElement('p');
  private readonly percent: HTMLButtonElement;
  private readonly expandBtn: HTMLButtonElement;
  private readonly codeBtn: HTMLButtonElement;
  private search: DiagramSearch | null = null;
  private readonly resize: ResizeObserver | null;
  private dialog: HTMLDialogElement | null = null;
  private placeholder: Comment | null = null;
  private art: Size | null = null;
  private at: Placement = { k: 1, x: 0, y: 0 };
  private inlineAt: Placement | null = null;
  /** Until the reader zooms or moves it, the diagram stays fitted when the pane is resized. */
  private touched = false;
  /** The box whose links are shown. */
  private picked: string | null = null;
  private frame = 0;
  private width = 0;
  svg = '';

  /** `pre` is the code block the diagram stands for; it becomes the figure's source view. */
  constructor(
    readonly source: string,
    pre: HTMLElement,
    private readonly scroller: HTMLElement,
  ) {
    this.figure.className = 'md-diagram is-loading';
    const head = document.createElement('div');
    head.className = 'md-diagram__head';
    this.label.className = 'md-diagram__label';
    this.label.textContent = 'Diagram';
    const tools = document.createElement('div');
    tools.className = 'md-diagram__tools';
    this.percent = button('percent', 'Fit the whole diagram (0)', () => this.reset(true));
    this.expandBtn = button('expand', 'Large view', () => this.toggleExpanded());
    this.codeBtn = button('code', 'Show the source', () => this.showCode(!this.figure.classList.contains('is-code')));
    tools.append(
      button('search', 'Find by name (⌘F)', () => this.toggleSearch()),
      button('out', 'Zoom out (−)', () => this.zoomBy(1 / STEP)),
      this.percent,
      button('in', 'Zoom in (+)', () => this.zoomBy(STEP)),
      this.expandBtn,
      this.codeBtn,
    );
    head.append(this.label, tools);
    this.viewport.className = 'md-diagram__viewport';
    this.viewport.tabIndex = 0;
    this.viewport.setAttribute('role', 'group');
    this.canvas.className = 'md-diagram__canvas';
    this.viewport.append(this.canvas);
    this.note.className = 'md-diagram__note';
    this.note.textContent = 'Drawing diagram…';
    pre.replaceWith(this.figure);
    this.figure.append(head, this.note, this.viewport, pre);
    this.listen();
    this.resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.onResize());
    this.resize?.observe(this.viewport);
  }

  /** Shows a drawing. `svg` comes from Mermaid's strict mode, which sanitises it. */
  setSvg(svg: string, label: string): void {
    this.svg = svg;
    this.label.textContent = label;
    this.canvas.innerHTML = svg;
    const el = this.canvas.querySelector('svg');
    const links = el !== null && hasLinks(el);
    this.viewport.classList.toggle('has-links', links);
    this.figure.classList.toggle('has-links', links);
    this.closeSearch();
    this.viewport.setAttribute('aria-label', `${label}. Drag to move, + and − to zoom, 0 to fit.${links ? ' Click a box to see what it is connected to.' : ''}`);
    if (this.picked !== null) this.pick(this.picked);
    const vb = (el?.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
    const w = vb[2] ?? 0;
    const h = vb[3] ?? 0;
    if (!el || !(w > 0) || !(h > 0)) {
      this.setError('The diagram is empty.');
      return;
    }
    // Its natural size; the rest of its inline style holds the diagram's colours.
    el.style.maxWidth = 'none';
    el.style.width = '';
    el.style.height = '';
    el.setAttribute('width', String(w));
    el.setAttribute('height', String(h));
    this.art = { w, h };
    this.figure.classList.remove('is-loading', 'is-error', 'is-code');
    this.layout();
  }

  /** Shows what a box is connected to; `null` shows the whole diagram again. */
  private pick(name: string | null): void {
    const el = this.canvas.querySelector('svg');
    this.picked = el && mark(el, name) ? name : null;
  }

  private toggleSearch(): void {
    if (this.search) {
      this.closeSearch();
      this.viewport.focus({ preventScroll: true });
      return;
    }
    const el = this.canvas.querySelector('svg');
    if (!el || !this.figure.classList.contains('has-links') || this.figure.classList.contains('is-code')) return;
    const noun = this.label.textContent === 'ER diagram' ? 'table' : 'box';
    this.search = new DiagramSearch(
      listBoxes(el),
      noun,
      (name) => this.goTo(name),
      () => this.toggleSearch(),
    );
    this.figure.append(this.search.dom);
    this.search.focus();
  }

  private closeSearch(): void {
    this.search?.dom.remove();
    this.search = null;
  }

  /** Shows one box close up, with what it is connected to. */
  private goTo(name: string): void {
    const svg = this.canvas.querySelector('svg');
    const el = svg && boxElement(svg, name);
    if (!el || !this.art) return;
    cancelAnimationFrame(this.frame);
    this.pick(name);
    const r = el.getBoundingClientRect();
    const v = this.viewport.getBoundingClientRect();
    const { k, x, y } = this.at;
    const part = { x: (r.left - v.left - x) / k, y: (r.top - v.top - y) / k, w: r.width / k, h: r.height / k };
    this.touched = true;
    // Beside the list of names, where there is room for both.
    const box = this.box();
    const beside = box.w - (this.search?.dom.offsetWidth ?? 0) - 16;
    this.glide(centreOn(part, beside >= 320 ? { ...box, w: beside } : box, this.art));
  }

  private redraw(): void {
    const el = this.canvas.querySelector('svg');
    if (el) el.replaceWith(el.cloneNode(true));
  }

  /** The source, with what is wrong with it. */
  setError(message: string, label = 'Diagram'): void {
    this.art = null;
    this.svg = '';
    this.canvas.replaceChildren();
    this.collapse();
    this.label.textContent = label;
    this.note.textContent = message;
    this.figure.classList.remove('is-loading', 'is-code');
    this.figure.classList.add('is-error');
  }

  /** The reader's zoom and position, to carry over when the document is rendered again. */
  get placement(): Placement | null {
    return this.touched && !this.dialog ? this.at : null;
  }

  restore(p: Placement): void {
    if (!this.art) return;
    this.touched = true;
    this.place(clampPan(p, this.box(), this.art));
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    this.resize?.disconnect();
    this.collapse();
  }

  private box(): Size {
    return { w: this.viewport.clientWidth, h: this.viewport.clientHeight };
  }

  private layout(): void {
    if (!this.art) return;
    this.width = this.viewport.clientWidth;
    if (!this.dialog && this.width > 0) {
      const max = Math.max(320, this.scroller.clientHeight * 0.75);
      this.viewport.style.height = `${viewportHeight(this.width, this.art, max)}px`;
    }
    if (this.touched) this.place(clampPan(this.at, this.box(), this.art));
    else this.reset(false);
  }

  private onResize(): void {
    // The height is set by layout() itself; only a new width (or the large view) needs work.
    const width = this.viewport.clientWidth;
    if (width === 0) {
      this.width = 0;
      return;
    }
    // WebKit drops an SVG's text when its scale changed while it was not displayed (source
    // shown, hidden tab): a new copy is laid out afresh.
    if (this.width === 0) this.redraw();
    if (this.dialog || width !== this.width) this.layout();
  }

  private place(p: Placement): void {
    this.at = p;
    this.canvas.style.transform = `translate(${p.x}px, ${p.y}px) scale(${p.k})`;
    this.percent.textContent = `${Math.max(1, Math.round(p.k * 100))}%`;
  }

  /** Moves there smoothly. Drawn frame by frame, so lines and text stay sharp all the way. */
  private glide(to: Placement): void {
    cancelAnimationFrame(this.frame);
    if (reducedMotion()) {
      this.place(to);
      return;
    }
    const from = this.at;
    const start = performance.now();
    const step = (now: number): void => {
      const t = Math.min(1, Math.max(0, (now - start) / ANIMATE_MS));
      const e = 1 - (1 - t) ** 3;
      this.place({ k: from.k + (to.k - from.k) * e, x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e });
      if (t < 1) this.frame = requestAnimationFrame(step);
    };
    this.frame = requestAnimationFrame(step);
  }

  private reset(smooth: boolean): void {
    if (!this.art) return;
    this.touched = false;
    const to = fit(this.box(), this.art);
    if (smooth) this.glide(to);
    else {
      cancelAnimationFrame(this.frame);
      this.place(to);
    }
  }

  private zoomBy(factor: number, cx?: number, cy?: number): void {
    if (!this.art) return;
    this.touched = true;
    const box = this.box();
    this.glide(zoomAt(this.at, this.at.k * factor, cx ?? box.w / 2, cy ?? box.h / 2, box, this.art));
  }

  private zoomTo(k: number, clientX: number, clientY: number): void {
    if (!this.art) return;
    cancelAnimationFrame(this.frame);
    this.touched = true;
    const r = this.viewport.getBoundingClientRect();
    this.place(zoomAt(this.at, k, clientX - r.left, clientY - r.top, this.box(), this.art));
  }

  private panBy(dx: number, dy: number, smooth = false): void {
    if (!this.art) return;
    this.touched = true;
    const to = clampPan({ k: this.at.k, x: this.at.x + dx, y: this.at.y + dy }, this.box(), this.art);
    if (smooth) this.glide(to);
    else {
      cancelAnimationFrame(this.frame);
      this.place(to);
    }
  }

  private listen(): void {
    const v = this.viewport;
    this.figure.addEventListener('keydown', (e) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.code !== 'KeyF' || !this.figure.classList.contains('has-links')) return;
      e.preventDefault();
      e.stopPropagation();
      if (this.search) this.search.focus();
      else this.toggleSearch();
    });
    let pinchFrom = 0;
    v.addEventListener(
      'wheel',
      (e) => {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          if (pinchFrom) return;
          const lines = e.deltaMode === 1 ? 16 : 1;
          const d = Math.max(-60, Math.min(60, e.deltaY * lines));
          this.zoomTo(this.at.k * Math.exp(-d * 0.01), e.clientX, e.clientY);
        } else if (this.dialog) {
          e.preventDefault();
          this.panBy(-e.deltaX, -e.deltaY);
        }
      },
      { passive: false },
    );
    v.addEventListener('gesturestart', (e) => {
      e.preventDefault();
      pinchFrom = this.at.k;
    });
    v.addEventListener('gesturechange', (e) => {
      e.preventDefault();
      const g = e as GestureEvent;
      if (pinchFrom) this.zoomTo(pinchFrom * g.scale, g.clientX, g.clientY);
    });
    v.addEventListener('gestureend', (e) => {
      e.preventDefault();
      pinchFrom = 0;
    });

    let last: { x: number; y: number } | null = null;
    let dragged = false;
    v.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      last = { x: e.clientX, y: e.clientY };
      dragged = false;
    });
    v.addEventListener('pointermove', (e) => {
      if (!last) return;
      if (!v.classList.contains('is-dragging')) {
        if (Math.hypot(e.clientX - last.x, e.clientY - last.y) < 3) return;
        dragged = true;
        v.classList.add('is-dragging');
        v.setPointerCapture(e.pointerId);
      }
      this.panBy(e.clientX - last.x, e.clientY - last.y);
      last = { x: e.clientX, y: e.clientY };
    });
    const drop = (): void => {
      last = null;
      v.classList.remove('is-dragging');
    };
    v.addEventListener('pointerup', drop);
    v.addEventListener('pointercancel', drop);
    v.addEventListener('pointerleave', () => {
      if (!v.classList.contains('is-dragging')) last = null;
    });
    v.addEventListener('click', (e) => {
      // The end of a drag is not a click, and the second click of a double one is for the zoom.
      if (!dragged && e.detail < 2 && v.classList.contains('has-links')) this.pick(boxAt(e.target));
    });
    v.addEventListener('dblclick', (e) => {
      e.preventDefault();
      const r = v.getBoundingClientRect();
      // On a large diagram shown small, straight to a size its text can be read at.
      const factor = e.shiftKey ? 1 / 2 : Math.max(2, READABLE / this.at.k);
      this.zoomBy(factor, e.clientX - r.left, e.clientY - r.top);
    });
    v.addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const pan = PAN_KEYS[e.key];
      if (pan) this.panBy(pan[0], pan[1], true);
      else if (e.key === '+' || e.key === '=') this.zoomBy(STEP);
      else if (e.key === '-') this.zoomBy(1 / STEP);
      else if (e.key === '0') this.reset(true);
      // In the large view Esc arrives as the dialog's "cancel".
      else if (e.key === 'Escape' && this.picked !== null && !this.dialog) this.pick(null);
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
  }

  private showCode(on: boolean): void {
    this.closeSearch();
    this.figure.classList.toggle('is-code', on);
    const title = on ? 'Show the diagram' : 'Show the source';
    this.codeBtn.title = title;
    this.codeBtn.setAttribute('aria-label', title);
    this.codeBtn.setAttribute('aria-pressed', String(on));
    if (!on) this.layout();
  }

  private toggleExpanded(): void {
    if (this.dialog) {
      this.collapse();
      return;
    }
    const dialog = document.createElement('dialog');
    if (typeof dialog.showModal !== 'function') return;
    dialog.className = 'md-diagram-dialog';
    dialog.setAttribute('aria-label', this.label.textContent ?? 'Diagram');
    dialog.addEventListener('cancel', (e) => {
      if (this.search) this.toggleSearch();
      else if (this.picked !== null) this.pick(null);
      else return;
      e.preventDefault();
    });
    dialog.addEventListener('close', () => this.collapse());
    // A click on the backdrop lands on the dialog itself.
    dialog.addEventListener('pointerdown', (e) => {
      if (e.target === dialog) this.collapse();
    });
    // The page keeps its height (and scroll position) while the figure is away.
    const hole = document.createElement('div');
    hole.className = 'md-diagram-hole';
    hole.style.height = `${this.figure.offsetHeight}px`;
    this.placeholder = document.createComment('diagram');
    this.figure.before(this.placeholder, hole);
    this.inlineAt = this.touched ? this.at : null;
    this.dialog = dialog;
    dialog.append(this.figure);
    document.body.append(dialog);
    this.viewport.style.height = '';
    dialog.showModal();
    this.setExpandTitle('Close the large view (Esc)');
    this.reset(false);
    this.viewport.focus({ preventScroll: true });
  }

  collapse(): void {
    const dialog = this.dialog;
    if (!dialog) return;
    this.dialog = null;
    const mark = this.placeholder;
    this.placeholder = null;
    if (mark?.isConnected) {
      if (mark.nextSibling instanceof HTMLElement) mark.nextSibling.remove();
      mark.replaceWith(this.figure);
    }
    if (dialog.open) dialog.close();
    dialog.remove();
    this.setExpandTitle('Large view');
    this.touched = this.inlineAt !== null;
    if (this.inlineAt) this.at = this.inlineAt;
    this.layout();
  }

  private setExpandTitle(title: string): void {
    this.expandBtn.title = title;
    this.expandBtn.setAttribute('aria-label', title);
    this.expandBtn.classList.toggle('is-open', this.dialog !== null);
  }
}

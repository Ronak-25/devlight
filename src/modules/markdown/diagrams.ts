import type { Mermaid, MermaidConfig } from 'mermaid';
import { DiagramView } from './diagramView';

/** Drawings kept for tabs that come back and for edits elsewhere in the document. */
const CACHE_SIZE = 40;
const cache = new Map<string, string>();
const failed = new Map<string, string>();

const LABELS: ReadonlyArray<[RegExp, string]> = [
  [/^erDiagram/, 'ER diagram'],
  [/^(flowchart|graph)\b/, 'Flowchart'],
  [/^sequenceDiagram/, 'Sequence diagram'],
  [/^classDiagram/, 'Class diagram'],
  [/^stateDiagram/, 'State diagram'],
  [/^gantt/, 'Gantt chart'],
  [/^pie/, 'Pie chart'],
  [/^journey/, 'User journey'],
  [/^mindmap/, 'Mind map'],
  [/^timeline/, 'Timeline'],
  [/^gitGraph/, 'Git graph'],
  [/^xychart/, 'XY chart'],
  [/^quadrantChart/, 'Quadrant chart'],
  [/^radar/, 'Radar chart'],
  [/^sankey/, 'Sankey diagram'],
  [/^treemap/, 'Treemap'],
  [/^kanban/, 'Kanban board'],
  [/^packet/, 'Packet diagram'],
  [/^block/, 'Block diagram'],
  [/^architecture/, 'Architecture diagram'],
  [/^requirementDiagram/, 'Requirement diagram'],
  [/^C4/, 'C4 diagram'],
];

/** What kind of diagram a source draws, past front matter, comments and directives. */
export function diagramLabel(source: string): string {
  const body = source
    .replace(/^\s*---\r?\n[\s\S]*?\r?\n---\s*/, '')
    .replace(/%%\{[\s\S]*?\}%%/g, '')
    .replace(/^\s*%%.*$/gm, '')
    .trim();
  return LABELS.find(([re]) => re.test(body))?.[1] ?? 'Diagram';
}

function remember(map: Map<string, string>, key: string, value: string): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > CACHE_SIZE) map.delete(map.keys().next().value as string);
}

// Series colours for charts, mind maps, timelines and boards: apart from each other, from the
// page and from the text drawn on them (white on dark, near-black on light).
const DARK_SERIES = ['#3a6ea5', '#a8642a', '#3c8552', '#8d4fa3', '#a34a58', '#2f8088', '#857526', '#5a62b5', '#7d6a5a', '#4f7f3a', '#a34f86', '#5f7285'];
const LIGHT_SERIES = ['#9cc3ec', '#f5bd86', '#9ed3ae', '#cfa9e0', '#eea3a9', '#93d0d4', '#e5d27a', '#b4baf0', '#d9c7b4', '#bcd99a', '#eeaed2', '#b9c8d6'];
// Bars first, lines over them after: these need the contrast between each other.
const DARK_PLOTS = '#3f78b5, #ffb454, #6fcf97, #d59bf0, #ff8f9c, #63d0d8';
const LIGHT_PLOTS = '#8dbbe8, #c2571a, #2f8f55, #8743b0, #c4364a, #14808a';

const numbered = (name: string, colors: readonly string[], from = 0): Record<string, string> =>
  Object.fromEntries(colors.map((c, i) => [`${name}${i + from}`, c]));

const themeName = (): string => document.documentElement.dataset['theme'] ?? 'dark';

/** Mermaid's colours, from the app's theme tokens. */
function config(at: HTMLElement = document.documentElement): MermaidConfig {
  const css = getComputedStyle(at);
  const token = (name: string, fallback: string): string => css.getPropertyValue(name).trim() || fallback;
  const dark = (at.dataset['theme'] ?? 'dark') !== 'light';
  const bg = token('--bg', dark ? '#1f1f1f' : '#ffffff');
  const fg = token('--fg', dark ? '#cccccc' : '#333333');
  const strong = token('--fg-strong', fg);
  const line = dark ? '#7f9db9' : '#5b7c99';
  const node = dark ? '#26313d' : '#eef4fb';
  const series = dark ? DARK_SERIES : LIGHT_SERIES;
  const onSeries = dark ? '#ffffff' : '#161616';
  return {
    startOnLoad: false,
    // Text in a diagram is never HTML, links do not run scripts, and the SVG is sanitised.
    securityLevel: 'strict',
    suppressErrorRendering: true,
    maxTextSize: 200_000,
    maxEdges: 2_000,
    theme: 'base',
    // Not the system font: its letter spacing changes with the size it is shown at, so labels
    // would outgrow their boxes while zooming.
    fontFamily: 'Arial, Helvetica, "Liberation Sans", sans-serif',
    themeVariables: {
      darkMode: dark,
      background: bg,
      fontSize: '14px',
      primaryColor: node,
      primaryTextColor: strong,
      primaryBorderColor: line,
      secondaryColor: dark ? '#2d2d30' : '#f3f3f3',
      tertiaryColor: dark ? '#252526' : '#f8f8f8',
      lineColor: line,
      textColor: fg,
      titleColor: strong,
      edgeLabelBackground: bg,
      noteBkgColor: dark ? '#3a3420' : '#fff8d6',
      noteTextColor: strong,
      noteBorderColor: dark ? '#7a6a35' : '#e0cd7a',
      rowOdd: bg,
      rowEven: dark ? '#262626' : '#f7f9fb',
      attributeBackgroundColorOdd: bg,
      attributeBackgroundColorEven: dark ? '#262626' : '#f7f9fb',
      ...numbered('cScale', series),
      ...numbered('cScaleInv', series.map(() => line)),
      ...numbered('cScaleLabel', series.map(() => onSeries)),
      ...numbered('git', series.slice(0, 8)),
      ...numbered('gitBranchLabel', series.slice(0, 8).map(() => onSeries)),
      ...numbered('pie', series, 1),
      pieOpacity: '1',
      pieStrokeColor: bg,
      pieOuterStrokeColor: bg,
      pieSectionTextColor: onSeries,
      pieTitleTextColor: strong,
      pieLegendTextColor: fg,
      xyChart: { plotColorPalette: dark ? DARK_PLOTS : LIGHT_PLOTS },
      radar: { curveOpacity: 0.2, graticuleColor: line, graticuleOpacity: 0.12, axisColor: line },
      packet: {
        startByteColor: fg,
        endByteColor: fg,
        labelColor: strong,
        titleColor: strong,
        blockStrokeColor: line,
        blockFillColor: node,
      },
    },
  };
}

let loading: Promise<Mermaid> | null = null;
/** Loaded with the first diagram; a document without one never pays for it. */
function loadMermaid(): Promise<Mermaid> {
  loading ??= import('mermaid').then(
    (m) => m.default,
    (e: unknown) => {
      loading = null; // the next render tries again
      throw e;
    },
  );
  return loading;
}

let nextId = 0;

async function drawSvg(source: string, key: string, at?: HTMLElement): Promise<string> {
  const mermaid = await loadMermaid();
  mermaid.initialize(config(at));
  const { svg } = await mermaid.render(`md-diagram-${++nextId}`, source);
  remember(cache, key, svg);
  return svg;
}

/** For paper: in the colours of `at`, which has the light theme. */
export async function drawLight(source: string, at: HTMLElement): Promise<string> {
  const key = `light\n${source}`;
  return cache.get(key) ?? drawSvg(source, key, at);
}

/** Mermaid's parse errors carry the lines around the problem; the first line says where. */
function errorText(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  return `This diagram could not be drawn. ${text.split('\n').slice(0, 1).join('').replace(/`/g, '').slice(0, 300)}`;
}

/** The diagrams of one preview. */
export class Diagrams {
  private views: DiagramView[] = [];

  constructor(private readonly scroller: HTMLElement) {}

  /**
   * Puts a viewer in place of every new ```mermaid block; those still in the page stay as they
   * are. Known drawings show at once, with the reader's zoom; an edited one shows its last drawing until the new
   * one is ready, so typing does not make the page jump.
   */
  mount(): void {
    const kept = this.views.filter((v) => this.scroller.contains(v.figure));
    const old = this.views.filter((v) => !kept.includes(v));
    const theme = themeName();
    const added = [...this.scroller.querySelectorAll<HTMLElement>(':not(figure) > pre > code.language-mermaid')].map((code, i) => {
      const source = code.textContent ?? '';
      const view = new DiagramView(source, code.parentElement as HTMLElement, this.scroller);
      const same = old.find((o) => o.source === source);
      const known = cache.get(`${theme}\n${source}`);
      const svg = known ?? (failed.has(source) ? '' : (same ?? old[i])?.svg);
      if (svg) {
        view.setSvg(svg, diagramLabel(source));
        const at = same?.placement;
        if (at) view.restore(at);
      }
      return view;
    });
    for (const o of old) o.destroy();
    this.views = [...kept, ...added];
    if (kept.length > 0 && added.length > 0) {
      this.views.sort((a, b) => (a.figure.compareDocumentPosition(b.figure) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    }
  }

  /** Leaves the large view, which takes its diagram out of the page. */
  collapse(): void {
    for (const v of this.views) v.collapse();
  }

  /** Draws what is not drawn yet for the current theme, top to bottom. */
  async draw(isCurrent: () => boolean): Promise<void> {
    const theme = themeName();
    for (const view of [...this.views]) {
      const key = `${theme}\n${view.source}`;
      const known = cache.get(key);
      if (known !== undefined && view.svg === known) continue;
      let svg = known;
      let error = failed.get(view.source);
      if (svg === undefined && error === undefined) {
        try {
          svg = await drawSvg(view.source, key);
        } catch (e) {
          error = errorText(e);
          remember(failed, view.source, error);
        }
      }
      if (!isCurrent() || theme !== themeName()) return;
      // A diagram above what is being read must not push it away.
      const el = this.scroller;
      const above = view.figure.getBoundingClientRect().bottom <= el.getBoundingClientRect().top;
      const height = el.scrollHeight;
      if (svg !== undefined) view.setSvg(svg, diagramLabel(view.source));
      else view.setError(error ?? 'This diagram could not be drawn.', diagramLabel(view.source));
      if (above) el.scrollTop += el.scrollHeight - height;
    }
  }

  destroy(): void {
    for (const v of this.views) v.destroy();
    this.views = [];
  }
}

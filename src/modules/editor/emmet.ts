/** Emmet's abbreviations: `ul>li.item$*3` and `m10-20` become markup and CSS, as templates for `snippet`. */

interface Item {
  tag: string;
  id: string;
  classes: string[];
  attrs: [string, string | null][];
  text: string | null;
  times: number;
  children: Item[];
  /** A bracket: only its children count. */
  group: boolean;
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const INLINE = new Set(['a', 'abbr', 'b', 'br', 'cite', 'code', 'em', 'i', 'img', 'input', 'kbd', 'label', 'mark', 'q', 's', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u']);
const KNOWN = new Set(
  (
    'a abbr address article aside audio b blockquote body br button canvas caption cite code col colgroup datalist dd del details dfn dialog div dl dt em embed ' +
    'fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hr html i iframe img input ins kbd label legend li link main mark menu meta meter nav noscript ' +
    'object ol optgroup option output p picture pre progress q s samp script section select small source span strong style sub summary sup svg table tbody td template textarea ' +
    'tfoot th thead time title tr track u ul var video wbr'
  ).split(' '),
);
/** Short names, with what they bring. */
const ALIAS: Readonly<Record<string, readonly [tag: string, ...attrs: [string, string][]]>> = {
  btn: ['button'],
  bq: ['blockquote'],
  fig: ['figure'],
  sect: ['section'],
  art: ['article'],
  hdr: ['header'],
  ftr: ['footer'],
  opt: ['option'],
  tarea: ['textarea'],
  a: ['a', ['href', '']],
  img: ['img', ['src', ''], ['alt', '']],
  iframe: ['iframe', ['src', '']],
  form: ['form', ['action', '']],
  label: ['label', ['for', '']],
  input: ['input', ['type', 'text']],
  link: ['link', ['rel', 'stylesheet'], ['href', '']],
  'link:css': ['link', ['rel', 'stylesheet'], ['href', 'style.css']],
  'script:src': ['script', ['src', '']],
  option: ['option', ['value', '']],
  'btn:s': ['button', ['type', 'submit']],
  'a:blank': ['a', ['href', ''], ['target', '_blank'], ['rel', 'noopener']],
};
const CHILD: Readonly<Record<string, string>> = { ul: 'li', ol: 'li', menu: 'li', table: 'tr', tbody: 'tr', thead: 'tr', tfoot: 'tr', tr: 'td', select: 'option', optgroup: 'option', datalist: 'option', dl: 'dt' };
const LOREM =
  'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua ut enim ad minim veniam quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat';

function lorem(words: number): string {
  const all = LOREM.split(' ');
  const text = Array.from({ length: words }, (_, i) => all[i % all.length]).join(' ');
  return `${text[0]!.toUpperCase()}${text.slice(1)}.`;
}

/** The abbreviation that ends at the end of `before`, if it can be one. */
export function markupAbbreviation(before: string, xml = false): string | null {
  // Back over it: spaces only inside [] and {}.
  let depth = 0;
  let i = before.length;
  while (i > 0) {
    const c = before[i - 1]!;
    if (c === ']' || c === '}') depth++;
    else if (c === '[' || c === '{') {
      if (depth === 0) break;
      depth--;
    } else if (depth === 0 && !/[\w.#>+^*$@:!()-]/.test(c)) break;
    else if (depth === 0 && c === '>' && /<[^<>]*$/.test(before.slice(0, i - 1))) break; // the end of a tag
    i--;
  }
  let text = before.slice(i);
  // `(` that belongs to the code around it.
  while (text.startsWith('(') && count(text, '(') > count(text, ')')) text = text.slice(1);
  text = text.replace(/^[>+^*:)@$-]+/, '');
  if (!text || depth !== 0 || /[>+^*(@:.#-]$/.test(text)) return null;
  if (text === '!' || /^lorem\d*$/.test(text)) return text;
  const first = /^\(*([\w:-]*)/.exec(text)?.[1] ?? '';
  const known = KNOWN.has(first) || first in ALIAS || /^input:\w+$/.test(first) || /^[a-z]+-[a-z-]+$/.test(first) || xml;
  // `.box` and `#main` are a div; a word that is no tag is just a word.
  return known || (first === '' && /^\(*[.#[]/.test(text)) || (/^[A-Z]\w*$/.test(first) && text !== first) ? text : null;
}

const count = (s: string, c: string): number => s.split(c).length - 1;

/** Null: not a complete abbreviation. */
export function parse(text: string): Item | null {
  let at = 0;
  const blank = (group: boolean): Item => ({ tag: '', id: '', classes: [], attrs: [], text: null, times: 1, children: [], group });
  const word = (): string => {
    const m = /^[\w$@:-]+/.exec(text.slice(at))?.[0] ?? '';
    at += m.length;
    return m;
  };
  const until = (close: string): string | null => {
    const open = text[at]!;
    let depth = 0;
    for (let i = at; i < text.length; i++) {
      if (text[i] === open) depth++;
      else if (text[i] === close && --depth === 0) {
        const inner = text.slice(at + 1, i);
        at = i + 1;
        return inner;
      }
    }
    return null;
  };
  const element = (): Item | null => {
    const it = blank(false);
    const start = at;
    it.tag = word();
    for (;;) {
      const c = text[at];
      if (c === '.' || c === '#') {
        at++;
        const w = word();
        if (!w) return null;
        if (c === '.') it.classes.push(w);
        else it.id = w;
      } else if (c === '[') {
        const inner = until(']');
        if (inner === null) return null;
        for (const m of inner.matchAll(/([\w:@.-]+)(?:=(?:"([^"]*)"|'([^']*)'|(\S*)))?/g)) it.attrs.push([m[1]!, m[2] ?? m[3] ?? m[4] ?? '']);
      } else if (c === '{') {
        const inner = until('}');
        if (inner === null) return null;
        it.text = inner;
      } else break;
    }
    return at === start ? null : it;
  };
  const list = (into: Item, nested: boolean): boolean => {
    /** Where the next one goes; `^` climbs back up. */
    const path = [into];
    for (;;) {
      let it: Item | null;
      if (text[at] === '(') {
        at++;
        it = blank(true);
        if (!list(it, true) || text[at++] !== ')') return false;
      } else it = element();
      if (!it) return false;
      if (text[at] === '*') {
        at++;
        const n = /^\d+/.exec(text.slice(at))?.[0];
        if (!n) return false;
        at += n.length;
        it.times = Math.min(Number(n), 200);
      }
      path[path.length - 1]!.children.push(it);
      const c = text[at];
      if (c === undefined) return !nested;
      if (c === ')') return nested;
      if (c === '>') path.push(it);
      else if (c === '^') {
        while (text[at] === '^') {
          at++;
          if (path.length > 1) path.pop();
        }
        continue;
      } else if (c !== '+') return false;
      at++;
    }
  };
  const root = blank(true);
  return list(root, false) ? root : null;
}

/** `$` is which one of several, `$$` with a zero, `$@-` backwards, `$@3` from 3. */
const numbered = (s: string, index: number, times: number): string =>
  s.replace(/(\$+)(?:@(-?)(\d*))?/g, (_, d: string, back: string | undefined, from: string | undefined) => {
    const start = Number(from || 1);
    return String(back ? start + times - 1 - index : start + index).padStart(d.length, '0');
  });

/** Text in a template: its own braces must not become places to fill in. */
const plain = (s: string): string => s.replace(/[{}\\]/g, '\\$&');

interface Options {
  jsx?: boolean;
  xml?: boolean;
}

export function expandMarkup(abbr: string, opts: Options = {}): string | null {
  if (abbr === '!') {
    if (opts.jsx || opts.xml) return null;
    return '<!DOCTYPE html>\n<html lang="${en}">\n<head>\n\t<meta charset="UTF-8">\n\t<meta name="viewport" content="width=device-width, initial-scale=1.0">\n\t<title>${Document}</title>\n</head>\n<body>\n\t${}\n</body>\n</html>';
  }
  const words = /^lorem(\d*)$/.exec(abbr);
  if (words) return lorem(Math.min(Number(words[1] || 30), 500));
  const root = parse(abbr);
  if (!root) return null;
  let total = 0;
  const render = (it: Item, parent: string, index: number, times: number): string[] => {
    const out: string[] = [];
    for (let i = 0; i < it.times; i++) {
      if (++total > 2000) return out;
      const n = it.times > 1 ? i : index;
      const of = it.times > 1 ? it.times : times;
      if (it.group) out.push(...it.children.flatMap((c) => render(c, parent, n, of)));
      else out.push(one(it, parent, n, of));
    }
    return out;
  };
  const one = (it: Item, parent: string, n: number, of: number): string => {
    const num = (s: string): string => plain(numbered(s, n, of));
    if (!it.tag && it.text !== null && !it.classes.length && !it.id && !it.attrs.length) return num(it.text);
    const text = /^lorem(\d*)$/.exec(it.tag);
    if (text) return lorem(Number(text[1] || 30));
    const alias = ALIAS[it.tag];
    const typed = /^input:(\w+)$/.exec(it.tag);
    const tag = numbered(typed ? 'input' : (alias?.[0] ?? it.tag) || CHILD[parent] || (INLINE.has(parent) ? 'span' : 'div'), n, of);
    const attrs = new Map<string, string | null>();
    const given = new Map(it.attrs);
    if (typed) attrs.set('type', typed[1]!);
    if (!opts.xml) for (const [k, v] of (alias?.slice(1) ?? []) as [string, string][]) attrs.set(k, v);
    if (it.id) attrs.set('id', it.id);
    if (it.classes.length) attrs.set('class', it.classes.join(' '));
    for (const [k, v] of given) attrs.set(k, v);
    let head = `<${tag}`;
    for (const [k, v] of attrs) {
      const name = opts.jsx ? (k === 'class' ? 'className' : k === 'for' ? 'htmlFor' : k) : k;
      head += ` ${name}="${v ? num(v) : '${}'}"`;
    }
    if (!opts.xml && VOID.has(tag)) return `${head}${opts.jsx ? ' />' : '>'}`;
    const inner = it.children.flatMap((c) => render(c, tag, n, of));
    const own = it.text === null ? '' : num(it.text);
    if (inner.length === 0) return `${head}>${own || '${}'}</${tag}>`;
    const inline = inner.length <= 2 && it.children.every((c) => !c.group && (c.tag === '' ? c.text !== null || INLINE.has(tag) : INLINE.has(ALIAS[c.tag]?.[0] ?? c.tag)));
    if (inline) return `${head}>${own}${inner.join('')}</${tag}>`;
    const lines = [...(own ? [own] : []), ...inner].join('\n').replace(/^/gm, '\t');
    return `${head}>\n${lines}\n</${tag}>`;
  };
  const out = root.children.flatMap((c) => render(c, '', 0, 1)).join('\n');
  // The cursor ends after it all.
  return total > 2000 ? null : `${out}\${}`;
}

// ---- CSS --------------------------------------------------------------------------------------------

/** Whole declarations. */
const FIXED: Readonly<Record<string, string>> = Object.fromEntries(
  (
    'db display:block|dn display:none|dib display:inline-block|di display:inline|df display:flex|dif display:inline-flex|dg display:grid|' +
    'fdc flex-direction:column|fdr flex-direction:row|fww flex-wrap:wrap|fw flex-wrap:wrap|jcc justify-content:center|jcsb justify-content:space-between|jcsa justify-content:space-around|jcfs justify-content:flex-start|jcfe justify-content:flex-end|' +
    'aic align-items:center|aifs align-items:flex-start|aife align-items:flex-end|ais align-items:stretch|acc align-content:center|asc align-self:center|' +
    'posa position:absolute|posr position:relative|posf position:fixed|poss position:sticky|' +
    'tac text-align:center|tal text-align:left|tar text-align:right|tdn text-decoration:none|tdu text-decoration:underline|ttu text-transform:uppercase|ttc text-transform:capitalize|' +
    'fwb font-weight:bold|fwn font-weight:normal|fsi font-style:italic|wsnw white-space:nowrap|toe text-overflow:ellipsis|' +
    'ovh overflow:hidden|ova overflow:auto|ovs overflow:scroll|cup cursor:pointer|curp cursor:pointer|vh visibility:hidden|vv visibility:visible|' +
    'bxzbb box-sizing:border-box|bxsn box-shadow:none|bdn border:none|oln outline:none|bgn background:none|lsn list-style:none|cb clear:both|usn user-select:none|pen pointer-events:none|wbba word-break:break-all'
  )
    .split('|')
    .map((x) => x.split(/ (.*)/s).slice(0, 2) as [string, string]),
);
const WITH_VALUE: Readonly<Record<string, readonly [property: string, unit: string]>> = {
  m: ['margin', 'px'], mt: ['margin-top', 'px'], mr: ['margin-right', 'px'], mb: ['margin-bottom', 'px'], ml: ['margin-left', 'px'],
  p: ['padding', 'px'], pt: ['padding-top', 'px'], pr: ['padding-right', 'px'], pb: ['padding-bottom', 'px'], pl: ['padding-left', 'px'],
  w: ['width', 'px'], h: ['height', 'px'], maw: ['max-width', 'px'], miw: ['min-width', 'px'], mah: ['max-height', 'px'], mih: ['min-height', 'px'],
  t: ['top', 'px'], r: ['right', 'px'], b: ['bottom', 'px'], l: ['left', 'px'], g: ['gap', 'px'], z: ['z-index', ''],
  fz: ['font-size', 'px'], fw: ['font-weight', ''], lh: ['line-height', ''], lts: ['letter-spacing', 'px'], op: ['opacity', ''], o: ['opacity', ''], fx: ['flex', ''],
  bdrs: ['border-radius', 'px'], bdw: ['border-width', 'px'], c: ['color', ''], bgc: ['background-color', ''], bg: ['background', ''], bdc: ['border-color', ''],
  bd: ['border', ''], gtc: ['grid-template-columns', ''], gtr: ['grid-template-rows', ''], trs: ['transition', ''], trf: ['transform', ''], bxs: ['box-shadow', ''], ff: ['font-family', ''],
};
const UNITS: Readonly<Record<string, string>> = { p: '%', e: 'em', r: 'rem' };

/** Only the start of a declaration can be one. */
export const cssAbbreviation = (before: string): string | null => /(?:^|[{;])\s*([a-z]+(?:[-\d.#a-f%]|px|r?em|v[hw]|auto|[per](?![a-z]))*!?)$/i.exec(before)?.[1] ?? null;

export function expandCss(abbr: string): string | null {
  const strong = abbr.endsWith('!');
  const text = strong ? abbr.slice(0, -1) : abbr;
  const end = strong ? ' !important;' : ';';
  const fixed = FIXED[text];
  if (fixed) return `${fixed.replace(':', ': ')}${end}`;
  const m = /^([a-z]+?)(#[0-9a-f]{1,8}|-?[\d.].*|auto|-auto)?$/i.exec(text);
  const rule = m ? WITH_VALUE[m[1]!] : undefined;
  if (!m || !rule) return null;
  const [property, unit] = rule;
  const raw = m[2];
  if (!raw) return `${property}: \${}${end}`;
  if (raw.startsWith('#')) {
    const hex = raw.slice(1);
    return `${property}: #${hex.length < 3 ? hex.repeat(hex.length === 1 ? 3 : 3) : hex}${end}`;
  }
  const values: string[] = [];
  // `10-20` are two values, `-10` and `10--5` have a negative one.
  for (const v of raw.matchAll(/(?:^|-)(-?)(auto|\d*\.?\d+)(px|r?em|v[hw]|%|[per])?/gi)) {
    const [, minus = '', n = '', u] = v;
    const negative = minus || (v.index === 0 && raw.startsWith('-') && n !== 'auto') ? '-' : '';
    values.push(n === 'auto' ? n : negative + n + (u ? (UNITS[u] ?? u) : Number(n) === 0 ? '' : unit));
  }
  return values.length ? `${property}: ${values.join(' ')}${end}` : null;
}

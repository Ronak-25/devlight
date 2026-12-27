/**
 * Short words that become code: offered in the list while typing, or with Tab right after the
 * word. In HTML, JSX and CSS also Emmet (`ul>li*3`, `m10`), with Tab.
 */
import { completionStatus, snippet, snippetCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { EditorState, Prec, type Extension } from '@codemirror/state';
import { keymap, type EditorView } from '@codemirror/view';
import { docLanguage } from './docLanguage';
import { cssAbbreviation, expandCss, expandMarkup, markupAbbreviation } from './emmet';

type Table = Readonly<Record<string, readonly [detail: string, template: string]>>;

const JS: Table = {
  log: ['print to the console', 'console.log(${});'],
  fn: ['function', 'function ${name}(${}) {\n\t${}\n}'],
  afn: ['async function', 'async function ${name}(${}) {\n\t${}\n}'],
  arrow: ['arrow function', 'const ${name} = (${}) => {\n\t${}\n};'],
  imp: ['import', "import { ${} } from '${module}';"],
  impd: ['import the default', "import ${name} from '${module}';"],
  forof: ['for … of', 'for (const ${item} of ${items}) {\n\t${}\n}'],
  fori: ['for with an index', 'for (let ${i} = 0; ${i} < ${items}.length; ${i}++) {\n\t${}\n}'],
  trycatch: ['try … catch', 'try {\n\t${}\n} catch (${error}) {\n\t${}\n}'],
  prom: ['promise', 'new Promise((resolve, reject) => {\n\t${}\n})'],
  timeout: ['setTimeout', 'setTimeout(() => {\n\t${}\n}, ${1000});'],
  desc: ['describe a group of tests', "describe('${name}', () => {\n\t${}\n});"],
  it: ['a test', "it('${does something}', () => {\n\t${}\n});"],
};
const REACT: Table = {
  us: ['useState', 'const [${value}, set${Value}] = useState(${});'],
  ue: ['useEffect', 'useEffect(() => {\n\t${}\n}, [${}]);'],
  um: ['useMemo', 'const ${value} = useMemo(() => ${}, [${}]);'],
  uc: ['useCallback', 'const ${name} = useCallback((${}) => {\n\t${}\n}, [${}]);'],
  rfc: ['React component', 'export function ${Name}() {\n\treturn (\n\t\t<div>${}</div>\n\t);\n}'],
};
const TS: Table = {
  int: ['interface', 'interface ${Name} {\n\t${}\n}'],
};
const TABLES: Readonly<Record<string, Table>> = {
  javascript: JS,
  jsx: { ...JS, ...REACT },
  typescript: { ...JS, ...TS },
  tsx: { ...JS, ...TS, ...REACT },
  python: {
    def: ['function', 'def ${name}(${}):\n\t${pass}'],
    cls: ['class', 'class ${Name}:\n\tdef __init__(self${}):\n\t\t${pass}'],
    ifmain: ['run as a program', 'if __name__ == "__main__":\n\t${main()}'],
    tryex: ['try … except', 'try:\n\t${pass}\nexcept ${Exception} as ${e}:\n\t${raise}'],
    withopen: ['open a file', 'with open(${path}) as ${f}:\n\t${pass}'],
    pr: ['print', 'print(${})'],
  },
  rust: {
    fn: ['function', 'fn ${name}(${}) {\n\t${}\n}'],
    pr: ['print', 'println!("${}");'],
    st: ['struct', 'struct ${Name} {\n\t${}\n}'],
    im: ['impl', 'impl ${Name} {\n\t${}\n}'],
    ma: ['match', 'match ${value} {\n\t${_} => ${},\n}'],
    tests: ['module of tests', '#[cfg(test)]\nmod tests {\n\tuse super::*;\n\n\t#[test]\n\tfn ${works}() {\n\t\t${}\n\t}\n}'],
  },
  go: {
    fn: ['function', 'func ${name}(${}) {\n\t${}\n}'],
    iferr: ['if there is an error', 'if err != nil {\n\treturn ${err}\n}'],
    forr: ['for … range', 'for ${_}, ${v} := range ${items} {\n\t${}\n}'],
    pr: ['print', 'fmt.Println(${})'],
    st: ['struct', 'type ${Name} struct {\n\t${}\n}'],
  },
  java: {
    sout: ['print', 'System.out.println(${});'],
    main: ['main method', 'public static void main(String[] args) {\n\t${}\n}'],
    fore: ['for each', 'for (${String} ${item} : ${items}) {\n\t${}\n}'],
  },
  php: {
    fn: ['function', 'function ${name}(${}) {\n\t${}\n}'],
    fore: ['foreach', 'foreach ($${items} as $${item}) {\n\t${}\n}'],
  },
  sql: {
    sel: ['SELECT', 'SELECT ${*}\nFROM ${table}\nWHERE ${};'],
    ins: ['INSERT', 'INSERT INTO ${table} (${columns})\nVALUES (${});'],
    upd: ['UPDATE', 'UPDATE ${table}\nSET ${column} = ${}\nWHERE ${};'],
  },
};
for (const id of ['postgresql', 'mysql', 'sqlite']) (TABLES as Record<string, Table>)[id] = TABLES['sql']!;

const MARKUP = new Set(['html', 'vue', 'svelte', 'php', 'xml', 'jsx', 'tsx']);
const STYLES = new Set(['css', 'scss', 'sass']);

const options = new Map<string, readonly Completion[]>();
function optionsFor(language: string): readonly Completion[] {
  let list = options.get(language);
  if (!list) {
    // After what the language server and the grammar offer.
    list = Object.entries(TABLES[language] ?? {}).map(([label, [detail, template]]) => snippetCompletion(template, { label, detail, type: 'text', boost: -60 }));
    options.set(language, list);
  }
  return list;
}

const inText = (state: EditorState, pos: number): boolean => /String|Comment|RegExp|TemplateString/.test(syntaxTree(state).resolveInner(pos, -1).name);

function source(ctx: CompletionContext): CompletionResult | null {
  const list = optionsFor(ctx.state.facet(docLanguage));
  if (list.length === 0) return null;
  const word = ctx.matchBefore(/[A-Za-z]+/);
  if (!word || /[.\w$#@-]/.test(ctx.state.sliceDoc(word.from - 1, word.from)) || inText(ctx.state, ctx.pos)) return null;
  return { from: word.from, options: list, validFor: /^[A-Za-z]*$/ };
}

/** Whether markup may start here in a JSX file: inside an element, or where a value begins. */
function markupPlace(state: EditorState, from: number): boolean {
  for (let n: ReturnType<typeof syntaxTree>['topNode'] | null = syntaxTree(state).resolveInner(from, -1); n; n = n.parent) {
    if (/^JSX(Element|Fragment|Text)/.test(n.name)) return true;
    if (/^JSX(Escape|OpenTag|SelfClosingTag|Attribute)/.test(n.name) || /String|Comment/.test(n.name)) return false;
  }
  return /(?:^|[^\w.])(?:return|=>|\(|\?|:|&&|\|\|)\s*$/.test(state.sliceDoc(Math.max(0, from - 60), from));
}

/** Tab: the short word or abbreviation before the cursor becomes code. False when there is none. */
export function expandAtCursor(view: EditorView): boolean {
  const { state } = view;
  const { main, ranges } = state.selection;
  if (state.readOnly || ranges.length > 1 || !main.empty) return false;
  const language = state.facet(docLanguage);
  const line = state.doc.lineAt(main.head);
  const before = line.text.slice(0, main.head - line.from);
  if (!before.trim()) return false;
  const put = (template: string, length: number): boolean => {
    snippet(template)(view, null, main.head - length, main.head);
    return true;
  };
  const word = /(?<![.\w$#@-])[A-Za-z]+$/.exec(before)?.[0];
  const own = word ? TABLES[language]?.[word] : undefined;
  if (word && own && !inText(state, main.head)) return put(own[1], word.length);
  if (STYLES.has(language)) {
    const abbr = cssAbbreviation(before);
    const out = abbr ? expandCss(abbr) : null;
    return abbr && out && inBlock(state, main.head) ? put(out, abbr.length) : false;
  }
  if (!MARKUP.has(language)) return false;
  const jsx = language === 'jsx' || language === 'tsx';
  const abbr = markupAbbreviation(before, language === 'xml');
  if (!abbr) return false;
  const from = main.head - abbr.length;
  if (jsx ? !markupPlace(state, from) : insideTag(state, from)) return false;
  const out = expandMarkup(abbr, { jsx, xml: language === 'xml' });
  return out ? put(out, abbr.length) : false;
}

/** Between the braces of a rule: outside them `p` is a selector. */
function inBlock(state: EditorState, pos: number): boolean {
  for (let n: ReturnType<typeof syntaxTree>['topNode'] | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) if (n.name === 'Block') return true;
  return false;
}

/** In a tag's own text, a script or a comment: there it is not markup. */
function insideTag(state: EditorState, from: number): boolean {
  for (let n: ReturnType<typeof syntaxTree>['topNode'] | null = syntaxTree(state).resolveInner(from, -1); n; n = n.parent) {
    if (/^(OpenTag|SelfClosingTag|CloseTag|Attribute|Script|ScriptText|StyleText|StyleSheet|Comment)$/.test(n.name)) return true;
    if (n.name === 'Element') return false;
  }
  return false;
}

export const snippets = (): Extension => [
  EditorState.languageData.of(() => [{ autocomplete: source }]),
  // Before Tab's indentation; after Claude's suggestions and the places of a snippet being filled.
  Prec.high(keymap.of([{ key: 'Tab', run: (view) => completionStatus(view.state) !== 'pending' && expandAtCursor(view) }])),
];

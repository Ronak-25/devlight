import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';

export interface FileSymbol {
  name: string;
  kind: string;
  /** From 1. */
  line: number;
  /** From 0. */
  column: number;
  depth: number;
}

/** Definitions in the grammars DevLite loads, by node name. */
const KINDS: Readonly<Record<string, string>> = {
  FunctionDeclaration: 'function',
  FunctionDefinition: 'function',
  FunctionItem: 'function',
  FunctionDecl: 'function',
  MethodDeclaration: 'method',
  MethodDecl: 'method',
  ConstructorDeclaration: 'constructor',
  ClassDeclaration: 'class',
  ClassDefinition: 'class',
  ClassSpecifier: 'class',
  StructSpecifier: 'struct',
  StructItem: 'struct',
  EnumItem: 'enum',
  EnumDeclaration: 'enum',
  TraitItem: 'trait',
  TraitDeclaration: 'trait',
  ImplItem: 'impl',
  ModItem: 'module',
  InterfaceDeclaration: 'interface',
  TypeAliasDeclaration: 'type',
  TypeSpec: 'type',
  NamespaceDeclaration: 'namespace',
  RuleSet: 'rule',
};
const NAMES = new Set([
  'VariableDefinition', 'PropertyDefinition', 'PrivatePropertyDefinition', 'TypeDefinition', 'VariableName', 'Definition', 'BoundIdentifier',
  'TypeIdentifier', 'Identifier', 'DefName', 'FieldName', 'Name', 'FieldIdentifier', 'QualifiedIdentifier', 'ScopedIdentifier', 'DestructorName',
]);
const FUNCTIONS = new Set(['ArrowFunction', 'FunctionExpression', 'ClassExpression']);
const HEADING = /^(?:ATX|Setext)Heading([1-6])$/;
const MAX = 5_000;

function nameOf(state: EditorState, node: SyntaxNode): string {
  const start = state.doc.lineAt(node.from);
  const head = state.sliceDoc(node.from, Math.min(node.to, start.to));
  // A selector or an `impl … for …` is its own name.
  if (node.name === 'RuleSet') return (state.sliceDoc(node.from, Math.min(node.to, node.from + 200)).split('{')[0] ?? '').replace(/\s+/g, ' ').trim();
  if (node.name === 'ImplItem') return head.replace(/\s*\{.*$/, '').trim();
  // In C-like languages the name is inside the declarator.
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (NAMES.has(c.name)) return state.sliceDoc(c.from, c.to);
    if (/Declarator$/.test(c.name)) {
      for (let d: SyntaxNode | null = c; d; d = d.firstChild) if (NAMES.has(d.name)) return state.sliceDoc(d.from, d.to);
    }
  }
  return '';
}

const headingText = (state: EditorState, at: number): string =>
  state.doc.lineAt(at).text.replace(/^\s*#{1,6}\s+|\s+#+\s*$/g, '').replace(/[*_`]|\[([^\]]*)\]\([^)]*\)/g, '$1').trim();

/** What a file defines, from its syntax tree; a Markdown file's headings. */
export function symbolsOf(state: EditorState): FileSymbol[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 400) ?? syntaxTree(state);
  const out: FileSymbol[] = [];
  const open: number[] = [];
  const add = (at: number, name: string, kind: string, depth: number): void => {
    const line = state.doc.lineAt(at);
    if (name && out.length < MAX) out.push({ name, kind, line: line.number, column: at - line.from, depth });
  };
  tree.iterate({
    enter: (ref) => {
      while (open.length > 0 && open[open.length - 1]! <= ref.from) open.pop();
      const heading = HEADING.exec(ref.name);
      if (heading) {
        const text = headingText(state, ref.from);
        add(ref.from, text, 'heading', Number(heading[1]) - 1);
        return false;
      }
      const kind = KINDS[ref.name];
      if (kind) {
        add(ref.from, nameOf(state, ref.node), kind, open.length);
        open.push(ref.to);
        return true;
      }
      // `const x = () => …` anywhere, and the constants of the file itself.
      if (ref.name === 'VariableDeclaration') {
        const parent = ref.node.parent?.name;
        const top = parent === 'Script' || parent === 'ExportDeclaration';
        let name: SyntaxNode | null = null;
        for (let c = ref.node.firstChild; c; c = c.nextSibling) {
          if (c.name === 'VariableDefinition') {
            if (name && top) add(name.from, state.sliceDoc(name.from, name.to), 'constant', open.length);
            name = c;
          } else if (name && FUNCTIONS.has(c.name)) {
            add(name.from, state.sliceDoc(name.from, name.to), c.name === 'ClassExpression' ? 'class' : 'function', open.length);
            name = null;
          }
        }
        if (name && top) add(name.from, state.sliceDoc(name.from, name.to), 'constant', open.length);
      }
      return true;
    },
  });
  // Headings: the smallest level is the first column.
  const least = out.reduce((m, s) => Math.min(m, s.depth), Infinity);
  return least > 0 && least < Infinity ? out.map((s) => ({ ...s, depth: s.depth - least })) : out;
}

/** Blocks looked at above the cursor for the headings it is under. */
const MAX_ABOVE = 3_000;

/**
 * What the cursor is in, outermost first: the functions and classes around it, or the headings
 * above it. From the syntax tree there already is; nothing is parsed for it.
 */
export function symbolsAround(state: EditorState, head = state.selection.main.head): FileSymbol[] {
  const tree = syntaxTree(state);
  const out: FileSymbol[] = [];
  const add = (at: number, name: string, kind: string): void => {
    const line = state.doc.lineAt(at);
    if (name) out.unshift({ name, kind, line: line.number, column: at - line.from, depth: 0 });
  };
  // At the start of a line's text the cursor counts as in what begins there.
  for (let n: SyntaxNode | null = tree.resolveInner(head, 1); n; n = n.parent) {
    const kind = KINDS[n.name];
    if (kind) add(n.from, nameOf(state, n), kind);
    else if (FUNCTIONS.has(n.name) && n.parent?.name === 'VariableDeclaration') {
      let name = n.prevSibling;
      while (name && name.name !== 'VariableDefinition') name = name.prevSibling;
      if (name) add(name.from, state.sliceDoc(name.from, name.to), n.name === 'ClassExpression' ? 'class' : 'function');
    }
    if (n.parent?.name !== 'Document' && n.name !== 'Document') continue;
    let level = 7;
    let block: SyntaxNode | null = n.name === 'Document' ? n.childBefore(head) : n;
    for (let i = 0; block && level > 1 && i < MAX_ABOVE; i++, block = block.prevSibling) {
      const heading = HEADING.exec(block.name);
      if (!heading || Number(heading[1]) >= level) continue;
      level = Number(heading[1]);
      add(block.from, headingText(state, block.from), 'heading');
    }
    break;
  }
  return out;
}

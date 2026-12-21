import type { StreamParser } from '@codemirror/language';

/**
 * Minimal GraphQL highlighter (queries + SDL). Written here instead of depending on
 * cm6-graphql, which pulls in the full `graphql` runtime and a linter we don't use.
 */
interface GraphqlState {
  inBlockString: boolean;
}

const KEYWORDS = new Set([
  'query', 'mutation', 'subscription', 'fragment', 'on', 'type', 'interface', 'union', 'enum',
  'input', 'scalar', 'schema', 'extend', 'implements', 'directive', 'repeatable',
]);
const ATOMS = new Set(['true', 'false', 'null']);

export const graphqlMode: StreamParser<GraphqlState> = {
  name: 'graphql',
  startState: () => ({ inBlockString: false }),
  copyState: (s) => ({ ...s }),
  token(stream, state) {
    if (state.inBlockString) {
      if (stream.skipTo('"""')) {
        stream.pos += 3;
        state.inBlockString = false;
      } else {
        stream.skipToEnd();
      }
      return 'string';
    }
    if (stream.eatSpace()) return null;
    if (stream.peek() === '#') {
      stream.skipToEnd();
      return 'comment';
    }
    if (stream.match('"""')) {
      state.inBlockString = true;
      return 'string';
    }
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/)) return 'string';
    if (stream.match(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/)) return 'number';
    if (stream.match(/^\$[_A-Za-z][_0-9A-Za-z]*/)) return 'variable-2';
    if (stream.match(/^@[_A-Za-z][_0-9A-Za-z]*/)) return 'meta';
    if (stream.match(/^[_A-Za-z][_0-9A-Za-z]*/)) {
      const word = stream.current();
      if (KEYWORDS.has(word)) return 'keyword';
      if (ATOMS.has(word)) return 'atom';
      return /^[A-Z]/.test(word) ? 'typeName' : 'propertyName';
    }
    if (stream.match('...') || stream.match(/^[!=|&:]/)) return 'operator';
    stream.next();
    return 'punctuation';
  },
  languageData: { commentTokens: { line: '#' } },
};

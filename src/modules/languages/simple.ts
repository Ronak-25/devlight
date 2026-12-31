import type { StreamParser } from '@codemirror/language';
import { simpleMode } from '@codemirror/legacy-modes/mode/simple-mode';

/**
 * Small keyword-level modes for languages CodeMirror has no grammar for. They colour comments,
 * strings, numbers, keywords and types; nothing here understands structure.
 */
interface Words {
  keywords: string;
  atoms?: string;
  /** What starts a comment that runs to the end of the line. */
  comment: RegExp;
  type?: RegExp;
  extra?: ReadonlyArray<{ regex: RegExp; token: string | string[]; sol?: boolean }>;
}

const word = (list: string): RegExp => new RegExp(`(?:${list.split(' ').join('|')})\\b`);

function mode({ keywords, atoms, comment, type, extra = [] }: Words): StreamParser<unknown> {
  return simpleMode({
    start: [
      { regex: comment, token: 'comment' },
      ...extra,
      { regex: /"(?:[^\\"]|\\.)*"?/, token: 'string' },
      { regex: word(keywords), token: 'keyword' },
      ...(atoms ? [{ regex: word(atoms), token: 'atom' }] : []),
      ...(type ? [{ regex: type, token: 'type' }] : []),
      { regex: /0x[\da-f_]+|\d[\d_]*(?:\.\d+)?/i, token: 'number' },
      // Whole words, so that "do" is not found inside "undo".
      { regex: /[A-Za-z_][\w]*/, token: 'variable' },
    ],
  }) as StreamParser<unknown>;
}

export const zig = mode({
  keywords:
    'const var fn pub return if else while for switch break continue struct enum union error try catch defer errdefer comptime inline extern export test usingnamespace and or orelse unreachable async await suspend resume threadlocal packed align',
  atoms: 'true false null undefined',
  comment: /\/\/.*/,
  type: /(?:[iu]\d+|f(?:16|32|64|80|128)|usize|isize|bool|void|noreturn|type|anyerror|anytype)\b/,
  extra: [{ regex: /@\w+/, token: 'builtin' }],
});

export const elixir = mode({
  keywords:
    'defmodule defmacro defmacrop defstruct defprotocol defimpl defguard defp def do end fn case cond if else unless when with for in try rescue catch after raise receive import alias require use and or not quote unquote',
  atoms: 'true false nil',
  comment: /#.*/,
  type: /[A-Z][\w.]*/,
  extra: [
    { regex: /@\w+/, token: 'meta' },
    { regex: /:[a-z_]\w*[?!]?/i, token: 'atom' },
  ],
});

export const hcl = mode({
  keywords: 'resource variable output provider module data locals terraform backend dynamic for_each for in if',
  atoms: 'true false null',
  comment: /(?:#|\/\/).*/,
  type: /(?:string|number|bool|list|map|set|object|any)\b/,
  extra: [{ regex: /([\w-]+)(\s*)(=)(?!=)/, token: ['property', '', 'operator'] }],
});

export const makefile = mode({
  keywords: 'ifeq ifneq ifdef ifndef else endif include define endef export override',
  comment: /#.*/,
  extra: [
    { regex: /([\w.\-/%$()]+)(\s*)([:+?]?=)/, token: ['variableName.definition', '', 'operator'], sol: true },
    { regex: /[\w.\-/%$() ]+:(?!=)/, token: 'keyword', sol: true },
    { regex: /\$(?:\([^)]*\)|\{[^}]*\}|[@<^+?*%$])/, token: 'variable' },
  ],
});

interface EnvLine {
  at: 'name' | 'equals' | 'value';
  /** Inside a value in these quotes, which may go over several lines. */
  quote: string | null;
}

/** `.env` files: names, values, and what is put into a value with `$NAME`. */
export const dotenv: StreamParser<unknown> = {
  startState: (): EnvLine => ({ at: 'name', quote: null }),
  copyState: (s) => ({ ...(s as EnvLine) }),
  languageData: { commentTokens: { line: '#' } },
  token(stream, state) {
    const s = state as EnvLine;
    if (s.quote) {
      if (s.quote !== "'" && stream.match(/^\$\{[^}]*\}|^\$[A-Za-z_]\w*/)) return 'typeName';
      if (s.quote !== "'" && stream.match(/^\\./)) return 'escape';
      if (stream.next() === s.quote) s.quote = null;
      else stream.eatWhile((c) => c !== s.quote && c !== '$' && c !== '\\');
      return 'string';
    }
    if (stream.sol()) s.at = 'name';
    if (stream.eatSpace()) return null;
    if (s.at === 'name') {
      if (stream.match(/^#.*/)) return 'comment';
      if (stream.match(/^export(?=\s)/)) return 'keyword';
      if (stream.match(/^[\w.-]+(?=\s*=)/)) {
        s.at = 'equals';
        return 'propertyName';
      }
      stream.skipToEnd();
      return 'invalid';
    }
    if (s.at === 'equals') {
      stream.next();
      s.at = 'value';
      return 'operator';
    }
    // A "#" begins a note only after a space.
    if (/^\s*$/.test(stream.string[stream.pos - 1] ?? '') && stream.match(/^#.*/)) return 'comment';
    const quote = stream.match(/^["'`]/);
    if (quote) {
      s.quote = (quote as RegExpMatchArray)[0];
      return 'string';
    }
    if (stream.match(/^\$\{[^}]*\}|^\$[A-Za-z_]\w*/)) return 'typeName';
    if (stream.match(/^(?:true|false|null|yes|no|on|off)(?=\s*(?:#|$))/i)) return 'atom';
    if (stream.match(/^-?\d+(?:\.\d+)?(?=\s*(?:#|$))/)) return 'number';
    stream.next();
    stream.eatWhile(/[^\s$]/);
    return 'string';
  },
};

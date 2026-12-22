import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

/** One highlight style for every language and both themes; colours are CSS variables. */
export const devliteHighlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.definitionKeyword, t.moduleKeyword, t.modifier, t.self], color: 'var(--syn-keyword)' },
  { tag: [t.string, t.special(t.string), t.character, t.attributeValue], color: 'var(--syn-string)' },
  { tag: [t.regexp, t.escape], color: 'var(--syn-regexp)' },
  { tag: [t.number, t.bool, t.null, t.atom, t.unit], color: 'var(--syn-number)' },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: 'var(--syn-comment)', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName)), t.macroName], color: 'var(--syn-function)' },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName), t.special(t.typeName)], color: 'var(--syn-type)' },
  { tag: [t.propertyName, t.attributeName, t.definition(t.propertyName)], color: 'var(--syn-property)' },
  { tag: [t.definition(t.variableName), t.special(t.variableName), t.local(t.variableName)], color: 'var(--syn-variable)' },
  { tag: [t.tagName, t.angleBracket], color: 'var(--syn-tag)' },
  { tag: [t.meta, t.annotation, t.processingInstruction, t.documentMeta], color: 'var(--syn-meta)' },
  { tag: [t.operator, t.derefOperator, t.compareOperator, t.arithmeticOperator, t.logicOperator], color: 'var(--syn-operator)' },
  { tag: t.labelName, color: 'var(--syn-property)' },
  { tag: [t.heading, t.heading1, t.heading2, t.heading3], fontWeight: 'bold', color: 'var(--syn-heading)' },
  { tag: t.strong, fontWeight: 'bold' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  // Markdown only: quotes read as asides, inline code as code.
  { tag: t.quote, color: 'var(--fg-muted)', fontStyle: 'italic' },
  { tag: t.monospace, color: 'var(--syn-string)' },
  { tag: [t.link, t.url], color: 'var(--syn-link)' },
  { tag: t.link, textDecoration: 'underline' },
  { tag: [t.inserted], color: 'var(--syn-inserted)' },
  { tag: [t.deleted], color: 'var(--syn-deleted)' },
  { tag: t.invalid, color: 'var(--danger)' },
]);

export const devliteHighlighting = syntaxHighlighting(devliteHighlightStyle);

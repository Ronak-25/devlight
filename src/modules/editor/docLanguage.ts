import { Facet } from '@codemirror/state';

/** The language of the document a state is for; set with its grammar. */
export const docLanguage = Facet.define<string, string>({ combine: (v) => v[0] ?? 'plaintext' });

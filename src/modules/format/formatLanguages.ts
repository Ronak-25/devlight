/** Languages the bundled Prettier formats, and the Prettier parser for each. Tiny: no Prettier here. */
export const BUNDLED_PARSERS: Readonly<Record<string, string>> = {
  javascript: 'babel',
  jsx: 'babel',
  typescript: 'babel-ts',
  tsx: 'babel-ts',
  json: 'json',
  css: 'css',
  scss: 'scss',
  less: 'less',
  markdown: 'markdown',
  yaml: 'yaml',
  html: 'html',
  vue: 'vue',
  graphql: 'graphql',
};

export function bundledParser(languageId: string): string | null {
  return BUNDLED_PARSERS[languageId] ?? null;
}

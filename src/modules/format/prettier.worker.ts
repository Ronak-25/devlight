/// <reference lib="webworker" />
/**
 * Bundled Prettier, off the UI thread. Each language's plugins load the first time that language
 * is formatted; nothing loads until a format is asked for.
 */
import { format } from 'prettier/standalone';
import type { Plugin } from 'prettier';

export interface FormatRequest {
  id: number;
  text: string;
  parser: string;
  filepath: string;
  tabWidth: number;
  useTabs: boolean;
}

export type FormatResponse = { id: number; ok: true; text: string } | { id: number; ok: false; error: string };

type PluginName = 'babel' | 'estree' | 'postcss' | 'markdown' | 'yaml' | 'html' | 'graphql';

const LOADERS: Record<PluginName, () => Promise<unknown>> = {
  babel: () => import('prettier/plugins/babel'),
  estree: () => import('prettier/plugins/estree'),
  postcss: () => import('prettier/plugins/postcss'),
  markdown: () => import('prettier/plugins/markdown'),
  yaml: () => import('prettier/plugins/yaml'),
  html: () => import('prettier/plugins/html'),
  graphql: () => import('prettier/plugins/graphql'),
};

const JS: PluginName[] = ['babel', 'estree'];
const NEEDS: Record<string, PluginName[]> = {
  babel: JS,
  'babel-ts': JS,
  json: JS,
  css: ['postcss'],
  scss: ['postcss'],
  less: ['postcss'],
  // Code blocks inside Markdown are formatted too when their language is loaded.
  markdown: ['markdown', ...JS, 'postcss'],
  yaml: ['yaml'],
  html: ['html', ...JS, 'postcss'],
  vue: ['html', ...JS, 'postcss'],
  graphql: ['graphql'],
};

const loaded = new Map<PluginName, Promise<Plugin>>();

function plugin(name: PluginName): Promise<Plugin> {
  let p = loaded.get(name);
  if (!p) {
    p = LOADERS[name]().then((m) => ((m as { default?: Plugin }).default ?? m) as Plugin);
    loaded.set(name, p);
  }
  return p;
}

self.onmessage = async (e: MessageEvent<FormatRequest>) => {
  const { id, text, parser, filepath, tabWidth, useTabs } = e.data;
  try {
    const needs = NEEDS[parser];
    if (!needs) throw new Error(`No bundled formatter for parser ${parser}`);
    const plugins = await Promise.all(needs.map(plugin));
    const out = await format(text, { parser, filepath, plugins, tabWidth, useTabs });
    self.postMessage({ id, ok: true, text: out } satisfies FormatResponse);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    self.postMessage({ id, ok: false, error: message } satisfies FormatResponse);
  }
};

import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const host = process.env['TAURI_DEV_HOST'];
const debug = Boolean(process.env['TAURI_ENV_DEBUG']);

/**
 * Tauri runs the page with `freezePrototype: true`, so `Object.prototype` is frozen and assigning
 * an inherited name such as `toString` or `constructor` on a plain object throws. A few
 * dependencies do exactly that while their module loads, which breaks the feature in release
 * builds only. Each case is rewritten to `Object.defineProperty`, which is allowed. The build fails
 * if a pattern is not found exactly once, so an upgrade of that dependency gets reviewed here.
 */
const FROZEN_PROTOTYPE_PATCHES: ReadonlyArray<{ module: RegExp; find: string; replace: string; why: string }> = [
  {
    // xterm.js 6.0.0 (key-code helpers): every terminal failed to open.
    module: /[\\/]@xterm[\\/]xterm[\\/]lib[\\/]xterm\.mjs$/,
    find: 'o.toString=s;',
    replace: 'Object.defineProperty(o,"toString",{value:s,writable:!0,configurable:!0,enumerable:!0});',
    why: 'xterm',
  },
  {
    // @codemirror/legacy-modes clike (C#): its keyword sets include "constructor" (Kotlin, Ceylon),
    // so the module threw on load and C# files had no highlighting.
    module: /[\\/]@codemirror[\\/]legacy-modes[\\/]mode[\\/]clike\.js$/,
    find: 'for (var i = 0; i < words.length; ++i) obj[words[i]] = true;',
    replace:
      'for (var i = 0; i < words.length; ++i) Object.defineProperty(obj, words[i], {value: true, writable: true, configurable: true, enumerable: true});',
    why: 'legacy-modes clike',
  },
];

function frozenPrototypeFixes(): Plugin {
  return {
    name: 'devlite:frozen-prototype-fixes',
    enforce: 'pre',
    transform(code, id) {
      const file = id.split('?')[0] ?? '';
      const patch = FROZEN_PROTOTYPE_PATCHES.find((p) => p.module.test(file));
      if (!patch) return null;
      const count = code.split(patch.find).length - 1;
      if (count !== 1) {
        this.error(
          `${patch.why} frozen-prototype fix: expected "${patch.find}" once in ${id}, found ${count}. Review vite.config.ts.`,
        );
      }
      return { code: code.replace(patch.find, patch.replace), map: null };
    },
  };
}

export default defineConfig({
  plugins: [react(), frozenPrototypeFixes()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host ?? false,
    ...(host ? { hmr: { protocol: 'ws', host, port: 1421 } } : {}),
    watch: { ignored: ['**/src-tauri/**'] },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  // The dev server pre-bundles dependencies with esbuild, which skips the transform above, so the
  // patched modules are served unbundled in dev too (otherwise terminals fail to open in `tauri dev`).
  optimizeDeps: { exclude: ['@xterm/xterm', '@codemirror/legacy-modes'] },
  // The bundled-Prettier worker loads each language's plugin as its own chunk.
  worker: { format: 'es' },
  build: {
    // WKWebView on macOS 12+ / WebView2 on Windows.
    target: process.env['TAURI_ENV_PLATFORM'] === 'windows' ? 'chrome105' : 'safari15',
    minify: !debug,
    sourcemap: debug,
    cssCodeSplit: true,
  },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['src/**/*.test.{ts,tsx}'],
  },
});

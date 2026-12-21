// Builds the e2e harness (the real frontend + a mocked backend) as static files:
//   npx vite build --config e2e/vite.config.ts      → e2e/dist
//   python3 -m http.server 1420 -d e2e/dist          → http://localhost:1420/e2e/
// (A built copy avoids the dev server's file watcher.)
import { resolve } from 'node:path';
import { mergeConfig } from 'vite';
import base from '../vite.config.ts';

export default mergeConfig(base, {
  build: {
    outDir: resolve(__dirname, 'dist'),
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: { input: { e2e: resolve(__dirname, 'index.html') } },
  },
});

// End-to-end smoke tests (Phase 10): the real DevLite frontend, built, against the in-memory
// backend in e2e/harness.ts, driven in WebKit (the engine of the macOS app; WebKitGTK on Linux).
//   npx playwright install webkit     (once)
//   npm run test:e2e
// Tauri's own WebDriver does not support macOS (WKWebView has no driver), so the Rust side is
// covered by `cargo test` and the live tests, and the window by these tests.
import { defineConfig, devices } from '@playwright/test';

const PORT = 4174;

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  fullyParallel: false,
  forbidOnly: Boolean(process.env['CI']),
  retries: process.env['CI'] ? 1 : 0,
  reporter: process.env['CI'] ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]] : 'list',
  outputDir: 'test-results',
  use: {
    baseURL: `http://localhost:${PORT}/e2e/`,
    trace: 'retain-on-failure',
    viewport: { width: 1280, height: 800 },
  },
  projects: [{ name: 'webkit', use: { ...devices['Desktop Safari'], viewport: { width: 1280, height: 800 } } }],
  webServer: {
    // A production build of the harness (minified, real chunks), served statically.
    command: `npx vite build --config e2e/vite.config.ts --logLevel warn && npx vite preview --config e2e/vite.config.ts --port ${PORT} --strictPort`,
    cwd: '..',
    url: `http://localhost:${PORT}/e2e/`,
    reuseExistingServer: !process.env['CI'],
    timeout: 120_000,
  },
});

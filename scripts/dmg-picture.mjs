// Draws src-tauri/dmg/background.html as the pictures behind the install window (once and twice
// the size). Run after a change to it: npm run dmg:picture. Uses the Chrome on this computer.
import { chromium } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const dir = new URL('../src-tauri/dmg/', import.meta.url);
const browser = await chromium.launch({ channel: 'chrome' });
for (const [scale, name] of [[1, 'background.png'], [2, 'background@2x.png']]) {
  const page = await browser.newPage({ viewport: { width: 680, height: 500 }, deviceScaleFactor: scale });
  await page.goto(new URL('background.html', dir).href);
  await page.screenshot({ path: fileURLToPath(new URL(name, dir)) });
}
await browser.close();

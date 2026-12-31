import { expect, test, type Page } from '@playwright/test';

const told = (page: Page) => page.evaluate(() => (window as unknown as { __e2e: { kv: Map<string, string> } }).__e2e.kv.get('settings.updateTold'));
const looks = (page: Page) =>
  page.evaluate(() => (window as unknown as { __e2e: { calls: string[] } }).__e2e.calls.filter((c) => c === 'update_check').length);

const card = (page: Page) => page.getByRole('status', { name: 'DevLite update' });
const inStatusBar = (page: Page) => page.getByRole('button', { name: 'Update to 0.2.0' });

test('a newer version opens the card once and stays in the status bar', async ({ page }) => {
  await page.goto('./?update');
  await expect(card(page)).toContainText('A new DevLite is ready');
  await expect(inStatusBar(page)).toBeVisible();
  expect(await told(page)).toBe('"0.2.0"');

  // Back in DevLite later: looked at again, not said again.
  await card(page).getByRole('button', { name: 'Later' }).click();
  await expect(card(page)).toHaveCount(0);
  const before = await looks(page);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => looks(page)).toBeGreaterThan(before);
  await expect(card(page)).toHaveCount(0);

  // The status bar opens it.
  await inStatusBar(page).click();
  await expect(card(page)).toBeVisible();
});

test('Download opens the installer in the browser and says how to install it', async ({ page }) => {
  await page.goto('./?update');
  await card(page).getByRole('button', { name: 'Download' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __e2e: { opened: unknown[] } }).__e2e.opened))
    .toContainEqual({ cmd: 'open_external', url: 'https://github.com/Ronak-25/devlight/releases/download/v0.2.0/DevLite_0.2.0_aarch64.dmg' });
  await expect(card(page)).toContainText('Drag DevLite to Applications');
});

test('nothing shows without a newer version', async ({ page }) => {
  await page.goto('./');
  await expect.poll(() => looks(page)).toBeGreaterThan(0);
  await expect(card(page)).toHaveCount(0);
  await expect(inStatusBar(page)).toHaveCount(0);
});

test('started from the disk image, it offers to move to Applications', async ({ page }) => {
  await page.goto('./?fromdmg');
  await page.getByRole('status', { name: 'Install DevLite' }).getByRole('button', { name: 'Move to Applications' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __e2e: { opened: unknown[] } }).__e2e.opened))
    .toContainEqual({ cmd: 'app_move' });
});

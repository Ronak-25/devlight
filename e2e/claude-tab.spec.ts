// The Claude tab: claude.ai in a native webview of its own, pinned before the project tabs.
// The webview itself is native (not in this page), so these tests check the strip, the calls
// the page makes and what it shows behind the webview, against the mocked backend.
import { expect, test, type Page } from '@playwright/test';

interface E2eState {
  calls: string[];
  unknown: Set<string>;
  opened: Record<string, unknown>[];
  claudeNet: { offline: boolean };
  claudeCover: boolean[];
}

const e2e = (page: Page) =>
  page.evaluate(() => {
    const s = (window as unknown as { __e2e: E2eState }).__e2e;
    return { calls: [...s.calls], unknown: [...s.unknown], opened: [...s.opened], cover: [...s.claudeCover] };
  });
const lastOpened = (page: Page) => async () => (await e2e(page)).opened.at(-1);
const claudeCalls = async (page: Page) => (await e2e(page)).calls.filter((c) => c.startsWith('claude_tab_'));

const errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors.length = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
});

test.afterEach(async ({ page }) => {
  expect((await e2e(page)).unknown).toEqual([]);
  expect(errors).toEqual([]);
});

async function openFolder(page: Page, query = ''): Promise<void> {
  await page.goto(`./${query}`);
  await page.getByRole('button', { name: 'Open Folder…' }).click();
  await expect(page.getByRole('treeitem', { name: 'src' })).toBeVisible();
}

test('Claude opens in a pinned tab only when asked, hides behind a project and closes', async ({ page }) => {
  await openFolder(page);
  const projects = page.getByRole('tablist', { name: 'Open projects' });
  const demo = projects.getByRole('tab', { name: 'demo' });
  await expect(demo).toHaveAttribute('aria-selected', 'true');

  // Nothing of Claude loads until it is opened.
  expect(await claudeCalls(page)).toEqual([]);
  await expect(page.getByRole('tablist', { name: 'Claude' })).toHaveCount(0);

  // The Claude button opens the tab under the top bar, above the status bar.
  await page.getByRole('button', { name: 'Open Claude in a tab' }).click();
  await expect.poll(lastOpened(page)).toEqual({ cmd: 'claude_tab_open', insets: { top: 40, right: 0, bottom: 24, left: 0 } });
  const claude = page.getByRole('tablist', { name: 'Claude' }).getByRole('tab', { name: 'Claude' });
  await expect(claude).toHaveAttribute('aria-selected', 'true');
  await expect(demo).toHaveAttribute('aria-selected', 'false');
  await expect(page.getByRole('button', { name: 'Open Claude in a tab' })).toHaveCount(0);
  // Behind the native view: the stage over the workbench (seen while claude.ai loads).
  const stage = page.getByRole('region', { name: 'Claude' });
  await expect(stage).toBeVisible();
  await expect(stage).toContainText('claude.ai');
  // The stage lies between the top bar and the status bar, as the native view does.
  const box = await stage.boundingBox();
  const viewport = page.viewportSize();
  expect(box).toMatchObject({ x: 0, y: 40, width: viewport?.width, height: (viewport?.height ?? 0) - 40 - 24 });

  // The project tab brings the project back; Claude stays open behind it.
  await demo.click();
  await expect.poll(lastOpened(page)).toEqual({ cmd: 'project_tab_switch', label: 'main' });
  await expect(demo).toHaveAttribute('aria-selected', 'true');
  await expect(claude).toHaveAttribute('aria-selected', 'false');
  await expect(stage).toHaveCount(0);
  await expect(page.getByRole('treeitem', { name: 'src' })).toBeVisible();

  // Clicking Claude shows it again (the same view: the backend only shows it).
  await claude.click();
  await expect.poll(lastOpened(page)).toMatchObject({ cmd: 'claude_tab_open' });
  await expect(claude).toHaveAttribute('aria-selected', 'true');

  // The right-click menu: the native view steps aside while it is open, then comes back.
  await claude.click({ button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Reload' })).toBeVisible();
  await expect.poll(async () => (await e2e(page)).cover).toEqual([true]);
  await menu.getByRole('menuitem', { name: 'Open in Browser' }).click();
  await expect.poll(lastOpened(page)).toEqual({ cmd: 'claude_tab_open_in_browser' });
  await expect.poll(async () => (await e2e(page)).cover).toEqual([true, false]);
  await claude.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Reload' }).click();
  await expect.poll(lastOpened(page)).toEqual({ cmd: 'claude_tab_reload' });

  // A top-bar button that changes the project (here: the sidebar) brings the project forward.
  await page.getByRole('button', { name: 'Sidebar' }).click();
  await expect.poll(lastOpened(page)).toEqual({ cmd: 'claude_tab_hide' });
  await expect(demo).toHaveAttribute('aria-selected', 'true');
  await expect(stage).toHaveCount(0);
  await expect(page.getByRole('treeitem', { name: 'src' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Sidebar' }).click();
  await claude.click();
  await expect(claude).toHaveAttribute('aria-selected', 'true');

  // ⌘⇧W closes the active tab, which is Claude: the project is shown again.
  await page.keyboard.press('Meta+Shift+W');
  await expect.poll(lastOpened(page)).toEqual({ cmd: 'claude_tab_close' });
  await expect(page.getByRole('tablist', { name: 'Claude' })).toHaveCount(0);
  await expect(demo).toHaveAttribute('aria-selected', 'true');
  await expect(stage).toHaveCount(0);

  // Opened again, and closed with its ×.
  await page.getByRole('button', { name: 'Open Claude in a tab' }).click();
  await expect(claude).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Close Claude' }).click();
  await expect.poll(lastOpened(page)).toEqual({ cmd: 'claude_tab_close' });
  await expect(page.getByRole('tablist', { name: 'Claude' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open Claude in a tab' })).toBeVisible();
  // The project tabs themselves were not touched.
  await expect(projects.getByRole('tab')).toHaveCount(1);
});

test('the Claude tab says when claude.ai cannot be reached, and Retry loads it', async ({ page }) => {
  await openFolder(page, '?claude=offline');
  await page.getByRole('button', { name: 'Open Claude in a tab' }).click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('Claude could not be loaded');
  await expect(alert).toContainText('could not reach claude.ai');

  // Still offline: the message stays.
  await alert.getByRole('button', { name: 'Retry' }).click();
  await expect.poll(lastOpened(page)).toEqual({ cmd: 'claude_tab_reload' });
  await expect(page.getByRole('alert')).toBeVisible();

  await alert.getByRole('button', { name: 'Open in Browser' }).click();
  await expect.poll(lastOpened(page)).toEqual({ cmd: 'claude_tab_open_in_browser' });

  // Back online: Retry loads claude.ai and the message goes.
  await page.evaluate(() => {
    (window as unknown as { __e2e: E2eState }).__e2e.claudeNet.offline = false;
  });
  await alert.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Claude' })).toContainText('claude.ai');
});

test('the Claude button is there on the welcome screen too', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByRole('tab', { name: 'Welcome' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Open Claude in a tab' }).click();
  await expect(page.getByRole('tablist', { name: 'Claude' }).getByRole('tab', { name: 'Claude' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: 'Welcome' })).toHaveAttribute('aria-selected', 'false');
  // Welcome brings the welcome page back; Claude stays open behind it.
  await page.getByRole('tab', { name: 'Welcome' }).click();
  await expect.poll(lastOpened(page)).toEqual({ cmd: 'claude_tab_hide' });
  await expect(page.getByRole('tab', { name: 'Welcome' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('region', { name: 'Claude' })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Claude' }).click();
  await page.getByRole('button', { name: 'Close Claude' }).click();
  await expect(page.getByRole('tab', { name: 'Welcome' })).toHaveAttribute('aria-selected', 'true');
});

import { expect, test, type Page } from '@playwright/test';

interface E2eState {
  unknown: Set<string>;
  opened: Record<string, unknown>[];
  files: Map<string, string>;
}
const opened = (page: Page, cmd: string) =>
  page.evaluate((c) => (window as unknown as { __e2e: E2eState }).__e2e.opened.filter((o) => o['cmd'] === c), cmd);
const errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors.length = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('./');
  await expect(page.getByRole('button', { name: 'Open Folder…' })).toBeVisible();
});
test.afterEach(async ({ page }) => {
  expect(await page.evaluate(() => [...(window as unknown as { __e2e: E2eState }).__e2e.unknown])).toEqual([]);
  expect(errors).toEqual([]);
});

async function openFolder(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Open Folder…' }).click();
  await expect(page.getByRole('treeitem', { name: 'src' })).toBeVisible();
}
const openReadme = (page: Page) => page.getByRole('treeitem', { name: 'README.md' }).click();
async function run(page: Page, name: string): Promise<void> {
  await page.keyboard.press('ControlOrMeta+Shift+p');
  const box = page.locator('.quick-open input').last();
  await box.fill(name);
  await box.press('Enter');
}

test('busy ports: finds one, stops it, and asks before force', async ({ page }) => {
  await run(page, 'Tools: Busy ports');
  const row = (port: string) => page.getByRole('row', { name: new RegExp(`^${port}`) });
  await expect(row('3000')).toContainText('/Users/me/code/shop');
  await expect(row('5000')).toContainText('AirPlay');
  await expect(row('5000').getByRole('button')).toHaveCount(0);
  await row('3000').getByRole('button', { name: 'Stop' }).click();
  await expect(row('3000')).toHaveCount(0);
  await row('5173').getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('button', { name: 'Force to Stop' }).click();
  await expect(row('5173')).toHaveCount(0);
  expect((await opened(page, 'port_stop')).map((o) => o['force'])).toEqual([false, false, true]);
});

test('small tools work without a project', async ({ page }) => {
  await run(page, 'Tools: JSON');
  await page.getByRole('textbox', { name: 'Input' }).fill('{"id":12345678901234567890}');
  await expect(page.locator('.tools__result')).toContainText('"id": 12345678901234567890');
  await page.getByRole('button', { name: 'Base64' }).click();
  await page.getByRole('textbox', { name: 'Input' }).fill('héllo');
  await expect(page.locator('.tools__result')).toHaveText('aMOpbGxv');
  await page.getByRole('button', { name: 'Decode' }).click();
  await expect(page.locator('.tools__result')).toContainText('not Base64');
  await page.getByRole('button', { name: 'UUID' }).click();
  await expect(page.locator('.tools__facts dd')).toHaveCount(5);
});

test('.env files: shows what is missing, never a value, and adds the names', async ({ page }) => {
  await page.evaluate(() => {
    const { files } = (window as unknown as { __e2e: E2eState }).__e2e;
    files.set('/work/demo/.env', 'API_KEY=super-secret\nPORT=3000\n');
    files.set('/work/demo/.env.example', 'API_KEY=\nPORT=\nMAIL_FROM=\n');
  });
  await openFolder(page);
  await run(page, 'Tools: .env files');
  const panel = page.locator('.tools');
  await expect(panel.getByRole('row', { name: /^MAIL_FROM/ })).toContainText('Missing');
  await expect(panel).not.toContainText('super-secret');
  await panel.getByRole('button', { name: 'Add 1 missing' }).click();
  await expect(panel.getByRole('row', { name: /^MAIL_FROM/ })).not.toContainText('Missing');
  await expect(page.locator('.cm-content').first()).toContainText('MAIL_FROM=');
});

test('Markdown: web pictures load only when asked, and the PDF has the whole document', async ({ page }) => {
  await page.evaluate(() => {
    (window as unknown as { __e2eMarkdownHtml: string }).__e2eMarkdownHtml =
      '<h1 id="md-a">Notes</h1><p><img src="https://a.example/1.png" alt="One" width="40"> <img src="https://a.example/gone.png" alt="Two"></p>' +
      '<pre><code class="language-json">{"a": 1}\n</code></pre><pre><code class="language-mermaid">graph TD; A--&gt;B\n</code></pre>';
  });
  await openFolder(page);
  await openReadme(page);
  await expect(page.locator('.md-preview .md-image-blocked')).toHaveCount(2);
  expect(await opened(page, 'image_fetch')).toEqual([]);
  await page.getByRole('button', { name: 'Load images' }).click();
  await expect(page.locator('.md-preview img[alt="One"]')).toHaveAttribute('width', '40');
  await expect(page.locator('.md-preview .md-image-blocked')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Load images' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Export as PDF' }).click();
  await expect.poll(async () => (await opened(page, 'pdf_write')).length).toBe(1);
  const html = String((await opened(page, 'pdf_write'))[0]!['html']);
  expect(html).toContain('Notes');
  expect(html).toContain('<svg');
  expect(html).toContain('alt="One"');
  expect(html).not.toContain('md-copy');
  await expect(page.locator('.print-page')).toHaveCount(0);
});

test('Markdown: a pasted picture is saved and linked', async ({ page }) => {
  await openFolder(page);
  await openReadme(page);
  await page.getByRole('button', { name: 'Source', exact: true }).click();
  await page.locator('.cm-content').first().click();
  const paste = (withText: boolean) =>
    page.evaluate((t) => {
      const data = new DataTransfer();
      data.items.add(new File([new Uint8Array([1, 2, 3])], 'image.png', { type: 'image/png' }));
      if (t) data.setData('text/plain', 'cells');
      const e = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(e, 'clipboardData', { value: data });
      document.querySelector('.cm-content')!.dispatchEvent(e);
    }, withText);
  await paste(false);
  await expect(page.locator('.cm-content').first()).toContainText('![](images/notes-1.png)');
  expect(await opened(page, 'image_save')).toEqual([{ cmd: 'image_save', doc: '/work/demo/README.md', data: 'AQID' }]);
  await paste(true);
  await expect(page.locator('.cm-content').first()).toContainText('cells');
  expect(await opened(page, 'image_save')).toHaveLength(1);
});

test('database: tables, rows, history and CSV', async ({ page }) => {
  await run(page, 'Tools: UUID'); // opens the panel
  await page.getByRole('tab', { name: 'Database' }).click();
  await page.locator('.db__tables').getByRole('button', { name: 'Connect' }).click();
  const tables = page.locator('.db__tables');
  await expect(tables).toContainText('recent_ordersview');
  await tables.getByRole('button', { name: 'Columns of users' }).click();
  await expect(tables.locator('.db__columns')).toContainText('email TEXT');
  await tables.getByRole('button', { name: 'users', exact: true }).click();
  await expect(page.locator('.grid')).toContainText('asha@example.com');
  await expect(page.locator('.db__editor .cm-content')).toContainText('SELECT * FROM "users" LIMIT 100;');
  await page.getByRole('button', { name: 'Save as CSV' }).click();
  await expect.poll(async () => (await opened(page, 'save_text_as'))[0]?.['content']).toBe('\uFEFFid,email\r\n1,asha@example.com\r\n2,\r\n');

  // What is typed is not lost when an earlier query comes back.
  await page.locator('.db__editor .cm-content').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('select 42');
  await page.getByRole('button', { name: 'History' }).click();
  await page.getByText('SELECT * FROM "users"').last().click();
  await expect(page.locator('.db__editor .cm-content')).toContainText('LIMIT 100');
  await page.getByRole('button', { name: 'History' }).click();
  await expect(page.getByText('select 42')).toBeVisible();
});

test('a shortcut can be changed, and changed back', async ({ page }) => {
  await run(page, 'Keyboard Shortcuts');
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /^Change Show or hide the bottom panel/ }).click();
  await page.keyboard.press('ControlOrMeta+b');
  await expect(dialog.getByRole('alert')).toContainText('Show or hide the sidebar');
  await page.keyboard.press('F6');
  await expect(dialog.getByRole('button', { name: /^Change Show or hide the bottom panel: F6/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  const panel = page.locator('.shell__bottom');
  await expect(panel).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+j');
  await expect(panel).toHaveCount(0);
  await page.keyboard.press('F6');
  await expect(panel).toHaveCount(1);
  await run(page, 'Keyboard Shortcuts');
  await dialog.getByRole('button', { name: 'Reset all (1)' }).click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+j');
  await expect(panel).toHaveCount(0);
});

test('a file given by the Finder opens with its project', async ({ page }) => {
  await page.goto('./?given=/work/demo/package.json');
  await openFolder(page);
  await expect(page.getByRole('tab', { name: /package\.json/ })).toBeVisible();
});

test('DevLite updates itself', async ({ page }) => {
  await page.goto('./?update=own');
  const card = page.getByRole('status', { name: 'DevLite update' });
  await card.getByRole('button', { name: 'Update Now' }).click();
  await expect(card.getByRole('progressbar')).toBeVisible();
  await card.getByRole('button', { name: 'Restart to Update' }).click();
  expect(await opened(page, 'update_restart')).toHaveLength(1);
});

test('a port is shared on the network, and in public only after a question', async ({ page }) => {
  await page.goto('./?tunnel');
  await expect(page.getByRole('button', { name: 'Open Folder…' })).toBeVisible();
  await run(page, 'Tools: Busy ports');
  await page.getByRole('button', { name: 'Share port 3000' }).click();
  await page.getByRole('menuitem', { name: /On This Network/ }).click();
  await expect(page.getByRole('button', { name: 'http://192.168.1.20:53000', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Share port 3000' }).click();
  await page.getByRole('menuitem', { name: /Public Link/ }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  expect((await opened(page, 'port_share')).length).toBe(0);
  await expect(page.getByText('trycloudflare')).toHaveCount(0);
  await page.getByRole('button', { name: 'Share port 3000' }).click();
  await page.getByRole('menuitem', { name: /Public Link/ }).click();
  await page.getByRole('button', { name: 'Make a Public Link' }).click();
  await expect(page.getByRole('button', { name: 'https://two-words.trycloudflare.com', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Stop sharing https://two-words.trycloudflare.com' }).click();
  await expect(page.getByText('trycloudflare')).toHaveCount(0);
});

test('the terminal starts by itself, once, each time the panel opens on it', async ({ page }) => {
  await openFolder(page);
  await page.keyboard.press('ControlOrMeta+j');
  await expect(page.locator('.xterm')).toHaveCount(1);
  await page.getByRole('button', { name: 'Kill Terminal' }).click();
  await expect(page.locator('.xterm')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Kill Terminal' })).toHaveCount(0);
  await page.keyboard.press('Control+`');
  await expect(page.locator('.xterm')).toHaveCount(1);
  await expect(page.locator('.terminal-panel__tabs')).toHaveCount(0);
});

test('zoom is for the whole window', async ({ page }) => {
  await openFolder(page);
  await page.keyboard.press('ControlOrMeta+=');
  await page.keyboard.press('ControlOrMeta+=');
  await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--zoom'))).toBe('1.25');
  await page.keyboard.press('ControlOrMeta+0');
  await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--zoom'))).toBe('1');
});

test('this repository gets a GitHub account and a name of its own', async ({ page }) => {
  await page.goto('./?git=1');
  await openFolder(page);
  await run(page, 'Git: GitHub Accounts');
  const dialog = page.getByRole('dialog', { name: 'GitHub accounts' });
  await expect(dialog.getByRole('radio', { name: /ann-home/ })).toContainText('No push access');
  await dialog.getByRole('radio', { name: /ann-work/ }).click();
  await expect(dialog.getByRole('radio', { name: /ann-work/ })).toBeChecked();
  await dialog.getByRole('textbox', { name: 'Email' }).fill('ann@work.example');
  await dialog.getByRole('button', { name: 'Save for This Repository' }).click();
  await expect(dialog.getByRole('button', { name: /Use This Mac/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'GitHub account ann-work' })).toBeVisible();
  expect((await opened(page, 'git_account_choose')).map((o) => o['login'])).toEqual(['ann-work']);
  expect((await opened(page, 'git_identity')).map((o) => o['email'])).toEqual(['ann@work.example']);
});

test('authors stand beside the lines, and lead to the commit', async ({ page }) => {
  await page.goto('./?git=1');
  await openFolder(page);
  await page.getByRole('treeitem', { name: 'src' }).click();
  await page.getByRole('treeitem', { name: 'app.ts' }).click();
  await expect(page.locator('.cm-content')).toBeVisible();
  await run(page, 'Git: Show or Hide Authors of Lines');
  const column = page.locator('.cm-blame');
  await expect(column.getByText(/Ravi Kumar/).first()).toBeVisible();
  await column.getByText(/Ravi Kumar/).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Show in Git Graph' }).click();
  await expect(page.getByRole('region', { name: 'Commit details' })).toBeVisible();
  await expect(page.getByRole('option')).toHaveCount(1);
  await page.getByRole('searchbox', { name: 'Search commits' }).fill('');
  await expect.poll(() => page.getByRole('option').count()).toBeGreaterThan(1);
  await page.keyboard.press('Escape');
  await run(page, 'Git: Show or Hide Authors of Lines');
  await expect(page.getByText(/Ravi Kumar/)).toHaveCount(0);
});

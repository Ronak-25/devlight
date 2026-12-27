import { expect, test, type Locator, type Page } from '@playwright/test';

// POSTMAN (the API testing tool), feature by feature, against the in-memory backend in
// e2e/harness.ts. `http_send` there echoes the request it got, so these tests check exactly
// what DevLite would send; the Rust side that really sends it is tested in src-tauri/src/http.

interface Sent {
  method: string;
  url: string;
  headers: [string, string][];
  body: { kind: string; text?: string; parts?: { name: string; value: string; file?: string }[] };
  timeoutMs: number;
  followRedirects: boolean;
  verifyTls: boolean;
}

const errors: string[] = [];
const apiFiles: string[] = [];

test.beforeEach(async ({ page }) => {
  errors.length = 0;
  apiFiles.length = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    // Playwright itself injects helpers into every frame; the HTML preview's sandbox (no
    // scripts allowed) rightly blocks them. Nothing of the app's own runs there.
    if (m.type() === 'error' && !m.text().includes("Blocked script execution in 'about:srcdoc'")) errors.push(m.text());
  });
  page.on('request', (r) => {
    if (/ApiClient/.test(r.url())) apiFiles.push(r.url());
  });
  await page.goto('./');
  await page.getByRole('button', { name: 'Open Folder…' }).click();
  await expect(page.getByRole('treeitem', { name: 'src' })).toBeVisible();
});

test.afterEach(async ({ page }) => {
  const unknown = await page.evaluate(() => [...(window as any).__e2e.unknown]);
  expect(unknown).toEqual([]);
  expect(errors).toEqual([]);
});

const toggle = (page: Page): Locator => page.getByRole('switch', { name: 'POSTMAN' });
const view = (page: Page): Locator => page.getByRole('region', { name: 'POSTMAN' });
const dialog = (page: Page): Locator => page.getByRole('dialog');

async function turnOn(page: Page): Promise<Locator> {
  await toggle(page).click();
  await expect(view(page).getByRole('textbox', { name: 'Request URL' })).toBeVisible();
  return view(page);
}

/** Types into a name prompt; `more`: another dialog follows (e.g. which collection). */
async function answer(page: Page, text: string, more = false): Promise<void> {
  await dialog(page).getByRole('textbox').fill(text);
  await dialog(page).getByRole('textbox').press('Enter');
  if (more) await expect(dialog(page).getByRole('textbox')).toHaveCount(0);
  else await expect(dialog(page)).toHaveCount(0);
}

const lastSent = (page: Page): Promise<Sent> =>
  page.evaluate(() => (window as any).__e2e.opened.filter((o: any) => o.cmd === 'http_send').at(-1).request);
const count = (page: Page, cmd: string): Promise<number> =>
  page.evaluate((c) => (window as any).__e2e.calls.filter((x: string) => x === c).length, cmd);

async function sendTo(page: Page, v: Locator, url: string): Promise<Sent> {
  await v.getByRole('textbox', { name: 'Request URL' }).fill(url);
  const before = await count(page, 'http_send');
  await v.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => count(page, 'http_send')).toBe(before + 1);
  return lastSent(page);
}

const tab = (v: Locator, name: string | RegExp): Locator => v.getByRole('tab', { name }).first();

// ---- Loading ------------------------------------------------------------------------------------

test('POSTMAN loads only when switched on, and frees itself when switched off', async ({ page }) => {
  // Off at start: no code downloaded, no screen, no icon, nothing asked of the backend.
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('.sidebar__tab[data-view="api"]')).toHaveCount(0);
  await page.waitForTimeout(300);
  expect(apiFiles).toEqual([]);
  expect(await count(page, 'http_send')).toBe(0);

  // On: the code and data load now.
  const v = await turnOn(page);
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'true');
  expect(apiFiles.length).toBeGreaterThan(0);
  const loadsAfterFirstOn = await count(page, 'kv_get');

  // Work that must survive: a saved request, an unsaved edit in an open tab.
  await v.getByRole('textbox', { name: 'Request URL' }).fill('https://api.example.com/keep');
  await v.getByRole('button', { name: 'Save', exact: true }).click();
  await answer(page, 'Kept request');
  await v.getByRole('button', { name: 'New request', exact: true }).click();
  await v.getByRole('textbox', { name: 'Request URL' }).fill('https://api.example.com/draft');

  // A request still running when switched off is cancelled.
  await v.getByRole('button', { name: 'New request', exact: true }).click();
  await sendTo(page, v, 'http://localhost/slow');
  await expect(v.getByText('Sending request…')).toBeVisible();
  const cancelsBefore = await count(page, 'http_cancel');

  // Off: the screen, the icon and the running request are gone.
  await toggle(page).click();
  await expect(view(page)).toHaveCount(0);
  await expect(page.locator('.sidebar__tab[data-view="api"]')).toHaveCount(0);
  await expect.poll(() => count(page, 'http_cancel')).toBe(cancelsBefore + 1);
  // The editor is usable again.
  await page.locator('.tree-row', { has: page.locator('.tree-row__name', { hasText: /^README\.md$/ }) }).click();
  await expect(page.getByRole('tab', { name: 'README.md', selected: true })).toBeVisible();

  // On again: everything is read back from storage (it was dropped from memory), nothing lost.
  const v2 = await turnOn(page);
  await expect.poll(() => count(page, 'kv_get')).toBeGreaterThan(loadsAfterFirstOn);
  await expect(v2.getByRole('button', { name: /GET\s*Kept request/ })).toBeVisible();
  await expect(v2.getByRole('tab', { name: /draft|New Request/ }).first()).toBeVisible();
  const tabNames = await v2.locator('.api-tabs__label').allTextContents();
  expect(tabNames.length).toBe(3);
  await v2.locator('.api-tabs__label').nth(1).click();
  await expect(v2.getByRole('textbox', { name: 'Request URL' })).toHaveValue('https://api.example.com/draft');

  // Off and straight back on: no stuck loading screen.
  await toggle(page).click();
  await toggle(page).click();
  await expect(view(page).getByRole('button', { name: /GET\s*Kept request/ })).toBeVisible();

  // Hiding (left icon / close button) is not switching off: the switch stays on.
  await page.locator('.sidebar__tab[data-view="api"]').click();
  await expect(view(page)).toHaveCount(0);
  await expect(toggle(page)).toHaveAttribute('aria-checked', 'true');
  await page.locator('.sidebar__tab[data-view="api"]').click();
  await view(page).getByRole('button', { name: 'Close POSTMAN' }).click();
  await expect(view(page)).toHaveCount(0);
  await expect(page.locator('.sidebar__tab[data-view="api"]')).toHaveCount(1);
});

// ---- Building requests --------------------------------------------------------------------------

test('every method, params, path variables, headers and settings are sent as set', async ({ page }) => {
  const v = await turnOn(page);
  for (const m of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
    await v.getByRole('combobox', { name: 'Method' }).selectOption(m);
    expect((await sendTo(page, v, 'api.test/m')).method).toBe(m);
  }
  await v.getByRole('combobox', { name: 'Method' }).selectOption('GET');

  // Missing scheme gets http://; query params follow the URL and back; unticked rows are left out.
  await v.getByRole('textbox', { name: 'Request URL' }).fill('api.test/orgs/:org/users/:id?page=2&sort=name');
  const query = v.getByRole('table', { name: 'Query parameters' });
  await expect(query.getByRole('textbox', { name: 'Key' })).toHaveCount(3);
  await query.getByRole('checkbox', { name: 'Enabled' }).nth(1).uncheck();
  const paths = v.getByRole('table', { name: 'Path variables' });
  await paths.getByRole('textbox', { name: 'Value' }).first().fill('acme');
  await paths.getByRole('textbox', { name: 'Value' }).nth(1).fill('a b/c');

  await tab(v, /^Headers/).click();
  const headers = v.getByRole('table', { name: 'Headers' });
  await headers.getByRole('textbox', { name: 'Header' }).last().fill('X-One');
  await headers.getByRole('textbox', { name: 'Value' }).first().fill('1');
  await headers.getByRole('textbox', { name: 'Header' }).last().fill('X-Off');
  await headers.getByRole('textbox', { name: 'Value' }).nth(1).fill('2');
  await headers.getByRole('checkbox', { name: 'Enabled' }).nth(1).uncheck();

  await tab(v, 'Settings').click();
  await v.getByRole('spinbutton', { name: 'Timeout' }).fill('5000');
  await v.getByRole('checkbox', { name: 'Follow redirects' }).uncheck();
  await v.getByRole('checkbox', { name: /Verify SSL/ }).uncheck();

  await v.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(v.getByRole('region', { name: 'Response' }).getByText('200 OK')).toBeVisible();
  const r = await lastSent(page);
  expect(r.url).toBe('http://api.test/orgs/acme/users/a%20b%2Fc?page=2');
  expect(r.headers).toEqual([['X-One', '1']]);
  expect(r.timeoutMs).toBe(5000);
  expect(r.followRedirects).toBe(false);
  expect(r.verifyTls).toBe(false);

  // ⌘↵ sends too.
  const before = await count(page, 'http_send');
  await v.getByRole('textbox', { name: 'Request URL' }).press('Meta+Enter');
  await expect.poll(() => count(page, 'http_send')).toBe(before + 1);

  // Bad URLs are explained, not sent.
  await v.getByRole('textbox', { name: 'Request URL' }).fill('ftp://files.test');
  await v.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(v.getByRole('alert')).toContainText('Only http:// and https://');
});

test('Bearer, Basic and API key auth', async ({ page }) => {
  const v = await turnOn(page);
  await v.getByRole('textbox', { name: 'Request URL' }).fill('https://api.test/me');
  await tab(v, /^Authorization/).click();
  const type = v.getByRole('combobox', { name: 'Auth type' });

  await type.selectOption('bearer');
  await v.getByRole('textbox', { name: 'Token' }).fill('tok123');
  await v.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await lastSent(page)).headers).toEqual([['Authorization', 'Bearer tok123']]);

  await type.selectOption('basic');
  await v.getByRole('textbox', { name: 'Username' }).fill('ann');
  await v.getByLabel('Password').fill('pässword');
  await v.getByRole('button', { name: 'Send', exact: true }).click();
  // base64 of the UTF-8 bytes of "ann:pässword"
  await expect.poll(async () => (await lastSent(page)).headers).toEqual([['Authorization', 'Basic YW5uOnDDpHNzd29yZA==']]);

  await type.selectOption('apikey');
  const form = v.locator('.api-form');
  await form.getByRole('textbox', { name: 'Key' }).fill('X-Api-Key');
  await form.getByRole('textbox', { name: 'Value' }).fill('k1');
  await v.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await lastSent(page)).headers).toEqual([['X-Api-Key', 'k1']]);
  await v.getByRole('combobox', { name: 'Add to' }).selectOption('query');
  await v.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await lastSent(page)).url).toBe('https://api.test/me?X-Api-Key=k1');

  // A header set by hand wins over auth.
  await type.selectOption('bearer');
  await tab(v, /^Headers/).click();
  const headers = v.getByRole('table', { name: 'Headers' });
  await headers.getByRole('textbox', { name: 'Header' }).last().fill('Authorization');
  await headers.getByRole('textbox', { name: 'Value' }).first().fill('Custom x');
  await v.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await lastSent(page)).headers).toEqual([['Authorization', 'Custom x']]);
});

test('JSON, raw, form-data and x-www-form-urlencoded bodies', async ({ page }) => {
  const v = await turnOn(page);
  await v.getByRole('combobox', { name: 'Method' }).selectOption('POST');
  await v.getByRole('textbox', { name: 'Request URL' }).fill('https://api.test/items');
  await tab(v, /^Body/).click();

  // raw starts as JSON (Postman's choices); a code editor with Beautify; bad JSON is pointed out.
  await expect(v.locator('.api-body-none')).toBeVisible();
  await v.getByRole('radio', { name: 'raw' }).check();
  await expect(v.getByRole('combobox', { name: 'Raw type' })).toHaveValue('json');
  const text = v.getByRole('textbox', { name: 'Request body' });
  await text.fill('{"a":1,"b":[true,null]}');
  await v.getByRole('button', { name: 'Beautify' }).click();
  await expect.poll(() => text.evaluate((el) => (el as HTMLElement).innerText.replace(/\n$/, ''))).toBe(
    '{\n  "a": 1,\n  "b": [\n    true,\n    null\n  ]\n}',
  );
  // It grows with its text: taller than the empty minimum, below the limit.
  const editorBox = v.locator('.api-code .cm-scroller');
  const tall = (await editorBox.boundingBox())?.height ?? 0;
  expect(tall).toBeGreaterThanOrEqual(150);
  await text.fill(Array.from({ length: 80 }, (_, i) => `"line ${i}"`).join('\n'));
  const capped = (await editorBox.boundingBox())?.height ?? 0;
  expect(capped).toBeGreaterThan(tall);
  expect(capped).toBeLessThanOrEqual(462);
  expect(await editorBox.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await text.fill('{\n  "a": 1,\n  "b": [\n    true,\n    null\n  ]\n}');
  await v.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await lastSent(page)).headers).toEqual([['Content-Type', 'application/json']]);
  expect((await lastSent(page)).body).toEqual({ kind: 'text', text: '{\n  "a": 1,\n  "b": [\n    true,\n    null\n  ]\n}' });
  await text.fill('{"a":');
  await expect(v.locator('.api-tip--warn')).toBeVisible();

  // Raw XML: changing the type keeps the text.
  await v.getByRole('combobox', { name: 'Raw type' }).selectOption('xml');
  await expect(text).toContainText('{"a":');
  await v.getByRole('textbox', { name: 'Request body' }).fill('<a>1</a>');
  await v.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await lastSent(page)).headers).toEqual([['Content-Type', 'application/xml']]);
  expect((await lastSent(page)).body).toEqual({ kind: 'text', text: '<a>1</a>' });

  // x-www-form-urlencoded.
  await v.getByRole('radio', { name: 'x-www-form-urlencoded' }).check();
  const fields = v.getByRole('table', { name: 'Form fields' });
  await fields.getByRole('textbox', { name: 'Key' }).last().fill('name');
  await fields.getByRole('textbox', { name: 'Value' }).first().fill('Ann Lee');
  await fields.getByRole('textbox', { name: 'Key' }).last().fill('q');
  await fields.getByRole('textbox', { name: 'Value' }).nth(1).fill('a&b=c');
  await v.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await lastSent(page)).body).toEqual({ kind: 'text', text: 'name=Ann+Lee&q=a%26b%3Dc' });
  expect((await lastSent(page)).headers).toEqual([['Content-Type', 'application/x-www-form-urlencoded']]);

  // form-data with a text field and a file.
  await v.getByRole('radio', { name: 'form-data' }).check();
  const data = v.getByRole('table', { name: 'Form data' });
  await data.getByRole('textbox', { name: 'Key' }).last().fill('title');
  await data.getByRole('textbox', { name: 'Value' }).first().fill('Logo');
  await data.getByRole('textbox', { name: 'Key' }).last().fill('upload');
  await data.getByRole('combobox', { name: 'Type' }).nth(1).selectOption('file');
  // No file chosen yet: explained, not sent.
  await v.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(v.getByRole('alert')).toContainText('Choose a file for the form field “upload”');
  await data.getByRole('button', { name: 'Choose file…' }).click();
  await expect(data.getByRole('button', { name: 'logo.png' })).toBeVisible();
  await v.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await lastSent(page)).body).toEqual({
    kind: 'multipart',
    parts: [
      { name: 'title', value: 'Logo' },
      { name: 'upload', value: '', file: '/work/demo/assets/logo.png' },
    ],
  });
});

// ---- Responses ----------------------------------------------------------------------------------

test('responses: JSON, raw, headers, HTML, image, binary, huge, status colours, errors, cancel', async ({ page }) => {
  const v = await turnOn(page);
  const res = v.getByRole('region', { name: 'Response' });

  await sendTo(page, v, 'https://api.test/users');
  await expect(res.locator('.api-status')).toHaveText('200 OK');
  await expect(res.locator('.api-status')).toHaveClass(/s-ok/);
  await expect(res.getByText('42 ms')).toBeVisible();
  // Pretty: a read-only code view with JSON colours; every object or array folds with its arrow.
  const viewer = res.getByRole('textbox', { name: 'Response body' });
  await expect(viewer).toContainText('"method": "GET"');
  await expect(viewer).toHaveAttribute('aria-readonly', 'true');
  const lines = await viewer.locator('.cm-line').count();
  await res.locator('.cm-foldGutter span[title="Fold line"]').nth(1).click();
  await expect(viewer.locator('.cm-foldPlaceholder')).toHaveCount(1);
  expect(await viewer.locator('.cm-line').count()).toBeLessThan(lines);
  await res.locator('.cm-foldGutter span[title="Unfold line"]').filter({ visible: true }).click();
  await expect(viewer.locator('.cm-foldPlaceholder')).toHaveCount(0);
  await expect(res.locator('.api-code--fill .cm-line').nth(1).locator('span').first()).toHaveText('"method"');
  await res.getByRole('button', { name: 'Raw' }).click();
  await expect(res.locator('.api-res__code')).toContainText('{"method":"GET"');
  await res.getByRole('tab', { name: /Headers/ }).click();
  await expect(res.getByRole('cell', { name: 'abc123' })).toBeVisible();

  for (const [path, text, cls] of [
    ['/missing', '404 Not Found', 's-client'],
    ['/boom', '500 Internal Server Error', 's-server'],
    ['/moved', '301 Moved Permanently', 's-redirect'],
  ] as const) {
    await sendTo(page, v, `https://api.test${path}`);
    await expect(res.locator('.api-status')).toHaveText(text);
    await expect(res.locator('.api-status')).toHaveClass(new RegExp(cls));
  }

  await sendTo(page, v, 'https://api.test/html');
  await res.getByRole('tab', { name: 'Body' }).click();
  await res.getByRole('button', { name: 'Preview' }).click();
  await expect(res.locator('iframe[title="HTML preview"]')).toHaveAttribute('sandbox', '');
  // Sandboxed with no permissions: the page is drawn, but its scripts cannot run.
  await expect(res.locator('iframe[title="HTML preview"]')).toHaveAttribute('srcdoc', '<h1>Hello page</h1>');

  await sendTo(page, v, 'https://api.test/image');
  await expect(res.getByRole('img', { name: 'Response' })).toBeVisible();

  await sendTo(page, v, 'https://api.test/binary');
  await expect(res.getByText(/Binary response \(application\/zip, 2\.00 KB\)/)).toBeVisible();

  await sendTo(page, v, 'https://api.test/huge');
  await expect(res.getByText(/larger than 10 MB/)).toBeVisible();
  await expect(res.getByText('10.00 MB+')).toBeVisible();

  // Unknown variable is flagged.
  await sendTo(page, v, 'https://api.test/{{missingVar}}');
  await expect(res.getByText('No value for {{missingVar}} in the active environment.')).toBeVisible();

  await sendTo(page, v, 'http://localhost:1/down');
  await expect(v.getByRole('alert')).toContainText('Could not connect to http://localhost:1/down');

  await sendTo(page, v, 'http://localhost/slow');
  await expect(v.getByRole('button', { name: 'Cancel' }).first()).toBeVisible();
  await res.getByRole('button', { name: 'Cancel' }).click();
  await expect(v.getByText('Request cancelled')).toBeVisible();
  await expect(v.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
});

// ---- Saving and reusing -------------------------------------------------------------------------

test('collections: save, save in place, save as, rename, duplicate, delete, filter', async ({ page }) => {
  const v = await turnOn(page);
  await tab(v, 'Collections').click();
  await v.getByRole('button', { name: 'New Collection' }).click();
  await answer(page, 'Users API');
  await v.getByRole('button', { name: 'New Collection' }).first().click();
  await answer(page, 'Admin API');

  await v.getByRole('textbox', { name: 'Request URL' }).fill('https://api.test/users');
  await v.getByRole('textbox', { name: 'Request URL' }).press('Meta+s');
  await answer(page, 'List users', true);
  await dialog(page).getByRole('button', { name: 'Users API' }).click();
  await expect(v.getByRole('button', { name: /GET\s*List users/ })).toBeVisible();
  await expect(v.locator('.api-tabs__dirty')).toHaveCount(0);

  // Edit: unsaved dot; Save writes in place without asking.
  await v.getByRole('combobox', { name: 'Method' }).selectOption('POST');
  await expect(v.locator('.api-tabs__dirty')).toHaveCount(1);
  await v.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(v.getByRole('button', { name: /POST\s*List users/ })).toBeVisible();

  // Save As (⇧⌘S) into the other collection.
  await v.getByRole('textbox', { name: 'Request URL' }).press('Meta+Shift+s');
  await answer(page, 'Copy of users', true);
  await dialog(page).getByRole('button', { name: 'Admin API' }).click();
  await expect(v.getByRole('button', { name: /POST\s*Copy of users/ })).toBeVisible();

  // Rename, duplicate, delete a request.
  await v.getByRole('button', { name: 'More actions for List users' }).click();
  await page.getByRole('menuitem', { name: 'Rename…' }).click();
  await answer(page, 'All users');
  await expect(v.getByRole('button', { name: /POST\s*All users/ })).toBeVisible();
  await v.getByRole('button', { name: 'More actions for All users' }).click();
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  await expect(v.locator('.api-tree__item', { hasText: 'All users' })).toHaveCount(2);
  await v.getByRole('button', { name: 'More actions for All users' }).last().click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  await dialog(page).getByRole('button', { name: 'Delete' }).click();
  await expect(v.locator('.api-tree__item', { hasText: 'All users' })).toHaveCount(1);

  // Filter.
  await v.getByRole('searchbox', { name: 'Filter collections' }).fill('copy');
  await expect(v.locator('.api-tree__item', { hasText: 'Copy of users' })).toBeVisible();
  await expect(v.locator('.api-tree__item', { hasText: 'All users' })).toHaveCount(0);
  await v.getByRole('searchbox', { name: 'Filter collections' }).fill('nothing-like-this');
  await expect(v.getByText('No match for “nothing-like-this”.')).toBeVisible();
  await v.getByRole('searchbox', { name: 'Filter collections' }).press('Escape');

  // Opening a saved request focuses its tab or opens it.
  await v.locator('.api-tree__item', { hasText: 'Copy of users' }).click();
  await expect(v.getByRole('tab', { name: /Copy of users/, selected: true })).toBeVisible();

  // Rename and delete a collection.
  await v.getByRole('button', { name: 'More actions for Admin API' }).click();
  await page.getByRole('menuitem', { name: 'Rename…' }).click();
  await answer(page, 'Admin v2');
  await v.getByRole('button', { name: 'More actions for Admin v2' }).click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  await dialog(page).getByRole('button', { name: 'Delete' }).click();
  await expect(v.getByText('Admin v2')).toHaveCount(0);
});

test('history: records, reopens, filters, removes and clears', async ({ page }) => {
  const v = await turnOn(page);
  await sendTo(page, v, 'https://api.test/one');
  await sendTo(page, v, 'https://api.test/missing');
  await sendTo(page, v, 'http://localhost:1/down');
  await tab(v, 'History').click();
  await expect(v.getByText('3 requests')).toBeVisible();
  const statuses = v.locator('.api-tree__status');
  await expect(statuses).toHaveText(['ERR', '404', '200']);

  await v.getByRole('searchbox', { name: 'Filter history' }).fill('one');
  await expect(statuses).toHaveText(['200']);
  await v.getByRole('searchbox', { name: 'Filter history' }).fill('');

  await v.getByRole('button', { name: /https:\/\/api\.test\/one/ }).click();
  await expect(v.locator('.api-tabs__label')).toHaveCount(2);
  await expect(v.getByRole('textbox', { name: 'Request URL' })).toHaveValue('https://api.test/one');

  await v.getByRole('button', { name: 'Remove from history' }).first().click();
  await expect(statuses).toHaveCount(2);
  await v.getByRole('button', { name: 'Clear', exact: true }).click();
  await dialog(page).getByRole('button', { name: 'Clear History' }).click();
  await expect(v.getByText('No history yet')).toBeVisible();
});

test('environments: variables everywhere, switch, rename, deactivate, delete', async ({ page }) => {
  const v = await turnOn(page);
  await v.getByRole('button', { name: 'Manage environments' }).click();
  await v.getByRole('button', { name: 'New Environment' }).click();
  await answer(page, 'Local');
  let vars = v.getByRole('table', { name: 'Variables of Local' });
  await vars.getByRole('textbox', { name: 'Variable' }).last().fill('base');
  await vars.getByRole('textbox', { name: 'Value' }).first().fill('http://localhost:3000');
  await vars.getByRole('textbox', { name: 'Variable' }).last().fill('token');
  await vars.getByRole('textbox', { name: 'Value' }).nth(1).fill('local-tok');
  await expect(v.getByRole('combobox', { name: 'Environment' })).not.toHaveValue('');

  await v.getByRole('button', { name: 'New Environment' }).click();
  await answer(page, 'Staging');
  vars = v.getByRole('table', { name: 'Variables of Staging' });
  await vars.getByRole('textbox', { name: 'Variable' }).last().fill('base');
  await vars.getByRole('textbox', { name: 'Value' }).first().fill('https://staging.test');
  await vars.getByRole('textbox', { name: 'Variable' }).last().fill('token');
  await vars.getByRole('textbox', { name: 'Value' }).nth(1).fill('stg-tok');

  // Variables in URL, query, header, auth and body.
  await v.getByRole('textbox', { name: 'Request URL' }).fill('{{base}}/v1?t={{token}}');
  await tab(v, /^Headers/).click();
  const headers = v.getByRole('table', { name: 'Headers' });
  await headers.getByRole('textbox', { name: 'Header' }).last().fill('X-Env');
  await headers.getByRole('textbox', { name: 'Value' }).first().fill('{{token}}');
  await tab(v, /^Authorization/).click();
  await v.getByRole('combobox', { name: 'Auth type' }).selectOption('bearer');
  await v.getByRole('textbox', { name: 'Token' }).fill('{{token}}');
  await v.getByRole('combobox', { name: 'Method' }).selectOption('POST');
  await tab(v, /^Body/).click();
  await v.getByRole('radio', { name: 'raw' }).check();
  await v.getByRole('textbox', { name: 'Request body' }).fill('{"t":"{{token}}"}');

  // Local active (the first one made).
  await v.getByRole('combobox', { name: 'Environment' }).selectOption({ label: 'Local' });
  await v.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await lastSent(page)).url).toBe('http://localhost:3000/v1?t=local-tok');
  let r = await lastSent(page);
  expect(r.headers).toEqual([
    ['X-Env', 'local-tok'],
    ['Authorization', 'Bearer local-tok'],
    ['Content-Type', 'application/json'],
  ]);
  expect(r.body).toEqual({ kind: 'text', text: '{"t":"local-tok"}' });

  // Switch to Staging from the head row.
  await v.getByRole('combobox', { name: 'Environment' }).selectOption({ label: 'Staging' });
  await v.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await lastSent(page)).url).toBe('https://staging.test/v1?t=stg-tok');

  // Rename, deactivate, delete.
  await v.getByRole('button', { name: 'More actions for Staging' }).click();
  await page.getByRole('menuitem', { name: 'Rename…' }).click();
  await answer(page, 'Stage');
  await expect(v.getByRole('combobox', { name: 'Environment' }).locator('option', { hasText: 'Stage' })).toHaveCount(1);
  await v.getByRole('button', { name: 'More actions for Stage' }).click();
  await page.getByRole('menuitem', { name: 'Deactivate' }).click();
  await expect(v.getByRole('combobox', { name: 'Environment' })).toHaveValue('');
  await v.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(v.getByText('No value for {{base}}, {{token}} in the active environment.')).toBeVisible();
  await v.getByRole('button', { name: 'More actions for Stage' }).click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  await dialog(page).getByRole('button', { name: 'Delete' }).click();
  await expect(v.getByRole('combobox', { name: 'Environment' }).locator('option')).toHaveCount(2);
});

test('tabs, shortcuts, closing unsaved work and resizing', async ({ page }) => {
  const v = await turnOn(page);
  await v.getByRole('textbox', { name: 'Request URL' }).press('Meta+t');
  await expect(v.locator('.api-tabs__label')).toHaveCount(2);
  await v.getByRole('textbox', { name: 'Request URL' }).fill('https://api.test/unsaved');

  // Closing unsaved work asks; Cancel keeps it, Don't Save drops it.
  await v.getByRole('button', { name: 'Close New Request' }).last().click();
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(v.locator('.api-tabs__label')).toHaveCount(2);
  await v.getByRole('button', { name: 'Close New Request' }).last().click();
  await dialog(page).getByRole('button', { name: "Don't Save" }).click();
  await expect(v.locator('.api-tabs__label')).toHaveCount(1);

  // Closing the last tab leaves a fresh one.
  await v.getByRole('button', { name: 'Close New Request' }).click();
  await expect(v.locator('.api-tabs__label')).toHaveCount(1);

  // ⌘S inside POSTMAN saves the request, not an editor file.
  await v.getByRole('textbox', { name: 'Request URL' }).fill('https://api.test/s');
  await v.getByRole('textbox', { name: 'Request URL' }).press('Meta+s');
  await expect(dialog(page)).toContainText('Save Request');
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();

  // The request/response split can be resized from the keyboard and reset.
  const req = v.locator('.api__req');
  const h0 = (await req.boundingBox())!.height;
  await v.getByRole('separator', { name: 'Resize request and response' }).focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect.poll(async () => (await req.boundingBox())!.height).toBeGreaterThan(h0 + 30);
  await v.getByRole('separator', { name: 'Resize request and response' }).dblclick();
  await expect.poll(async () => Math.round((await req.boundingBox())!.height)).toBe(Math.round(h0));

  // The sidebar can be hidden.
  await v.getByRole('button', { name: 'Toggle collections sidebar' }).click();
  await expect(v.getByRole('complementary')).toHaveCount(0);
  await v.getByRole('button', { name: 'Toggle collections sidebar' }).click();
  await expect(v.getByRole('complementary')).toBeVisible();
});

test('pasting a curl command fills in the request', async ({ page }) => {
  const v = await turnOn(page);
  const url = v.getByRole('textbox', { name: 'Request URL' });
  const curl = `curl --url 'https://api.example.com/api/user/profile' \\
  -H 'Authorization: eyJfake.token' \\
  -H 'Timezone: Asia/Calcutta' \\
  -H 'Accept: application/json, text/plain, */*'`;
  await url.focus();
  await url.evaluate((el, text) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, curl);
  await expect(url).toHaveValue('https://api.example.com/api/user/profile');
  await tab(v, /Headers/).click();
  await expect(v.getByRole('textbox', { name: 'Value' }).nth(1)).toHaveValue('Asia/Calcutta');
  await v.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await lastSent(page)).url).toBe('https://api.example.com/api/user/profile');
  const sent = await lastSent(page);
  expect(sent.method).toBe('GET');
  expect(sent.headers).toEqual(expect.arrayContaining([['Authorization', 'eyJfake.token'], ['Timezone', 'Asia/Calcutta']]));

  // Typed (not pasted) and sent: read in the same way.
  await url.fill(`curl -X POST https://api.example.com/users -d '{"a":1}'`);
  await v.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await lastSent(page)).url).toBe('https://api.example.com/users');
  expect((await lastSent(page)).method).toBe('POST');
  await expect(url).toHaveValue('https://api.example.com/users');
});

test('request tabs: rename, menus, close others with a prompt, all-tabs list and Copy as cURL', async ({ page }) => {
  const v = await turnOn(page);
  const strip = v.getByRole('tablist', { name: 'Open requests' });
  // Rename from the title row; the tab follows.
  const name = v.getByRole('textbox', { name: 'Request name' });
  await name.fill('List users');
  await name.press('Enter');
  await expect(strip.getByRole('tab', { name: /GET\s*List users/ })).toBeVisible();
  await v.getByRole('textbox', { name: 'Request URL' }).fill('https://api.test/users');
  await expect(v.locator('.api-tabs__tab.is-dirty')).toHaveCount(1);

  // Copy as cURL from the Send menu (clipboard stubbed: WebKit tests have none).
  await page.evaluate(() => {
    (window as any).__copied = '';
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t: string) => ((window as any).__copied = t) }, configurable: true });
  });
  await v.getByRole('button', { name: 'More send options' }).click();
  await page.getByRole('menuitem', { name: 'Copy as cURL' }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__copied)).toBe('curl https://api.test/users \\\n  -L \\\n  -m 30');

  // Duplicate from the tab's menu, then a new tab with +.
  await strip.getByRole('tab', { name: /List users/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Duplicate Tab' }).click();
  await expect(strip.getByRole('tab', { name: /List users Copy/ })).toHaveAttribute('aria-selected', 'true');
  await v.getByRole('textbox', { name: 'Request URL' }).fill('https://api.test/users/copy');
  await v.locator('.api-tabs-wrap').getByRole('button', { name: 'New request' }).click();
  await expect(strip.getByRole('tab')).toHaveCount(3);

  // The ⌄ list shows every tab and switches to one.
  await v.getByRole('button', { name: 'All open tabs' }).click();
  await page.getByRole('menuitem', { name: /GET\s+List users\s+•/ }).click();
  await expect(strip.getByRole('tab', { name: /GET\s*List users$/ })).toHaveAttribute('aria-selected', 'true');

  // Close Other Tabs asks about each unsaved one; Cancel stops, Don't Save goes on.
  await strip.getByRole('tab', { name: /GET\s*List users$/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Close Other Tabs' }).click();
  await expect(dialog(page)).toContainText('List users Copy');
  await dialog(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(strip.getByRole('tab')).toHaveCount(3);
  await strip.getByRole('tab', { name: /GET\s*List users$/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Close Other Tabs' }).click();
  await dialog(page).getByRole('button', { name: "Don't Save" }).click();
  await expect(strip.getByRole('tab')).toHaveCount(1);
  await expect(strip.getByRole('tab', { name: /List users/ })).toBeVisible();

  // The dot on an unsaved tab is its close button; it asks first.
  await v.getByRole('button', { name: 'Close List users' }).click();
  await dialog(page).getByRole('button', { name: "Don't Save" }).click();
  await expect(strip.getByRole('tab')).toHaveCount(1);
  await expect(strip.getByRole('tab', { name: /New Request/ })).toBeVisible();

  // Close POSTMAN (×) only hides it: unsaved work is there when it comes back.
  await v.getByRole('textbox', { name: 'Request URL' }).fill('https://api.test/kept');
  await v.getByRole('button', { name: 'Close POSTMAN' }).click();
  await expect(view(page)).toHaveCount(0);
  await expect(dialog(page)).toHaveCount(0);
  await page.locator('.sidebar__tab[data-view="api"]').click();
  await expect(view(page).getByRole('textbox', { name: 'Request URL' })).toHaveValue('https://api.test/kept');
  await expect(view(page).locator('.api-tabs__tab.is-dirty')).toHaveCount(1);

  // Removing a row (×) removes only that row.
  await tab(v, /^Headers/).click();
  const headers = v.getByRole('table', { name: 'Headers' });
  await headers.getByRole('textbox', { name: 'Header' }).last().fill('X-One');
  await headers.getByRole('textbox', { name: 'Header' }).last().fill('X-Two');
  await headers.getByRole('button', { name: 'Remove row' }).first().click();
  await expect(headers.getByRole('textbox', { name: 'Header' }).first()).toHaveValue('X-Two');
});

test('POSTMAN is the first tab in the file tab line and switches with the files', async ({ page }) => {
  const v = await turnOn(page);
  const line = page.locator('.tabbar').first();
  const postman = line.getByRole('tab', { name: /POSTMAN/ });
  await expect(postman).toHaveAttribute('aria-selected', 'true');
  // A file opened while POSTMAN is in front: the file comes forward; POSTMAN stays, first.
  await page.locator('.tree-row', { has: page.locator('.tree-row__name', { hasText: /^README\.md$/ }) }).click();
  await expect(v).toHaveCount(0);
  await expect(line.getByRole('tab').first()).toHaveText(/POSTMAN/);
  await expect(postman).toHaveAttribute('aria-selected', 'false');
  await expect(line.getByRole('tab', { name: /README\.md/ })).toHaveAttribute('aria-selected', 'true');
  await page.locator('.tree-row', { has: page.locator('.tree-row__name', { hasText: /^package\.json$/ }) }).click();
  await expect(line.getByRole('tab')).toHaveText([/POSTMAN/, /README\.md/, /package\.json/]);
  // Its tab brings it back, under the tab line (the tab line stays visible); a file tab hides it again.
  await postman.click();
  await expect(view(page)).toBeVisible();
  await expect(line).toBeVisible();
  const top = (await view(page).boundingBox())?.y ?? 0;
  expect(top).toBeGreaterThanOrEqual(((await line.boundingBox())?.y ?? 0) + 30);
  await expect(line.getByRole('tab', { name: /package\.json/ })).toHaveAttribute('aria-selected', 'false');
  await line.getByRole('tab', { name: /package\.json/ }).click();
  await expect(view(page)).toHaveCount(0);
  // × closes the tab only: POSTMAN stays on, and its icon opens it again with its tab.
  await line.getByRole('button', { name: 'Close POSTMAN tab' }).click();
  await expect(postman).toHaveCount(0);
  await expect(toggle(page)).toBeChecked();
  await page.locator('.sidebar__tab[data-view="api"]').click();
  await expect(view(page)).toBeVisible();
  await expect(line.getByRole('tab').first()).toHaveText(/POSTMAN/);
  // The Close button inside POSTMAN closes its tab too.
  await view(page).getByRole('button', { name: 'Close POSTMAN' }).click();
  await expect(postman).toHaveCount(0);
});

test('indent guides draw in the body editor and the Pretty response under the app’s style policy', async ({ page }) => {
  // Like the desktop app: Tauri adds a nonce to style-src, which turns off 'unsafe-inline', so
  // style="…" attributes are refused. The guides must not depend on them.
  await page.route('**/*', async (route) => {
    if (route.request().resourceType() !== 'document') return route.continue();
    const res = await route.fetch();
    await route.fulfill({ response: res, headers: { ...res.headers(), 'content-security-policy': "style-src 'self' 'unsafe-inline' 'nonce-e2e'" } });
  });
  await page.reload();
  await page.getByRole('button', { name: 'Open Folder…' }).click();
  const v = await turnOn(page);
  await v.getByRole('combobox', { name: 'Method' }).selectOption('POST');
  await v.getByRole('textbox', { name: 'Request URL' }).fill('https://api.test/items');
  await tab(v, /^Body/).click();
  await v.getByRole('radio', { name: 'raw' }).check();
  await v.getByRole('textbox', { name: 'Request body' }).fill('{"a":{"b":[1,{"c":2}]}}');
  await v.getByRole('button', { name: 'Beautify' }).click();
  const guides = (sel: string): Promise<string[]> =>
    v.locator(sel).evaluateAll((els) => els.map((el) => getComputedStyle(el).getPropertyValue('--g').trim() || '0'));
  // {  "a": {  "b": [  1,  {  "c": 2  }  ]  }  }
  await expect.poll(() => guides('.api-code .cm-line')).toEqual(['0', '1', '2', '3', '3', '4', '3', '2', '1', '0']);
  // Three guides on a level-3 line, each in its own colour.
  const layers = await v.locator('.api-code .cm-line').nth(3).evaluate((el) => getComputedStyle(el).backgroundImage);
  const colours = layers.split(/,\s*(?=linear-gradient)/);
  expect(colours.length).toBe(3);
  expect(new Set(colours).size).toBe(3);
  await v.getByRole('button', { name: 'Send', exact: true }).click();
  const viewer = v.getByRole('textbox', { name: 'Response body' });
  await expect(viewer).toBeVisible();
  const levels = await guides('.api-code--fill .cm-line');
  expect(Math.max(...levels.map(Number))).toBeGreaterThanOrEqual(2);
  // This stand-in policy is stricter than the app's about whole style sheets (the app hashes its
  // own); what matters here is that no inline style attribute was refused.
  const refusedSheets = errors.filter((e) => e.startsWith('Refused to apply a stylesheet'));
  errors.splice(0, errors.length, ...errors.filter((e) => !refusedSheets.includes(e)));
  expect(errors.filter((e) => /inline style/i.test(e))).toEqual([]);
});

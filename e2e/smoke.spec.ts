import { expect, test, type Page } from '@playwright/test';

interface E2eState {
  calls: string[];
  writes: { path: string; content: string }[];
  unknown: Set<string>;
}

const state = (page: Page) =>
  page.evaluate(() => {
    const s = (window as unknown as { __e2e: E2eState }).__e2e;
    return { calls: [...s.calls], writes: [...s.writes], unknown: [...s.unknown] };
  });

const errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors.length = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.goto('./');
});

test.afterEach(async ({ page }) => {
  // Every backend command the UI used is mocked, and nothing failed in the page.
  expect((await state(page)).unknown).toEqual([]);
  expect(errors).toEqual([]);
});

async function openFolder(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Open Folder…' }).click();
  await expect(page.getByRole('treeitem', { name: 'src' })).toBeVisible();
}

async function openFromExplorer(page: Page, ...names: string[]): Promise<void> {
  for (const name of names) {
    // A folder row's accessible name includes its chevron ("▸src"), so match the name element.
    const exact = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
    await page.locator('.tree-row', { has: page.locator('.tree-row__name', { hasText: exact }) }).click();
  }
  await expect(page.getByRole('tab', { name: names[names.length - 1], selected: true })).toBeVisible();
}

const editor = (page: Page) => page.locator('.cm-content').first();

test('boots to the welcome screen and reports first paint', async ({ page }) => {
  await expect(page.getByRole('heading', { name: 'DevLite' })).toBeVisible();
  await expect.poll(async () => (await state(page)).calls).toContain('mark_ready');
  // The editor (CodeMirror) is a lazy chunk: the welcome screen does not load it.
  await expect(page.locator('.cm-editor')).toHaveCount(0);
});

test('opens a folder and shows a highlighted file', async ({ page }) => {
  await openFolder(page);
  await expect(page.getByRole('treeitem', { name: 'README.md' })).toBeVisible();
  await openFromExplorer(page, 'src', 'app.ts');
  await expect(editor(page)).toContainText('export function add(a: number, b: number): number');
  // Highlighting applied: the keyword sits in a styled span.
  await expect(editor(page).locator('span', { hasText: 'export' }).first()).toBeVisible();
});

test('edits and saves a file', async ({ page }) => {
  await openFolder(page);
  await openFromExplorer(page, 'src', 'app.ts');
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type('// edited in e2e');
  await expect(page.locator('.tab.is-active.is-dirty')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+s');
  await expect
    .poll(async () => (await state(page)).writes.find((w) => w.path.endsWith('/src/app.ts'))?.content ?? '')
    .toContain('// edited in e2e');
  await expect(page.locator('.tab.is-active.is-dirty')).toHaveCount(0);
});

test('quick open finds and opens a file', async ({ page }) => {
  await openFolder(page);
  await page.keyboard.press('ControlOrMeta+p');
  const box = page.getByRole('dialog', { name: 'Go to file' });
  await box.getByPlaceholder('Go to file…').fill('util');
  await expect(box.getByRole('option').first()).toContainText('util.py');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { name: 'util.py', selected: true })).toBeVisible();
  await expect(editor(page)).toContainText('def greet(name):');
});

test('closing an edited tab asks first and can discard', async ({ page }) => {
  await openFolder(page);
  await openFromExplorer(page, 'README.md');
  await page.getByRole('button', { name: 'Source', exact: true }).click();
  await editor(page).click();
  await page.keyboard.type('unsaved ');
  await page.getByRole('button', { name: 'Close README.md' }).click();
  const dialog = page.getByRole('dialog', { name: 'Do you want to save the changes you made to README.md?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: "Don't Save" }).click();
  await expect(page.getByRole('tab', { name: 'README.md' })).toHaveCount(0);
  expect((await state(page)).writes).toEqual([]);
});

test('split view shows the file in two panes', async ({ page }) => {
  await openFolder(page);
  await openFromExplorer(page, 'package.json');
  await page.keyboard.press('ControlOrMeta+\\');
  await expect(page.locator('.cm-editor')).toHaveCount(2);
});

test('markdown preview renders the open document', async ({ page }) => {
  await openFolder(page);
  await openFromExplorer(page, 'README.md');
  await expect(page.locator('.md-preview h1')).toHaveText('Demo');
  await expect.poll(async () => (await state(page)).calls).toContain('markdown_render');
});

test('resources panel lists usage and stops idle language servers', async ({ page }) => {
  await openFolder(page);
  await page.keyboard.press('ControlOrMeta+j');
  await page.getByRole('tab', { name: 'Resources' }).click();
  await expect(page.locator('.resources__table')).toContainText('typescript (demo)');
  await expect(page.locator('.resources__table')).toContainText('DevLite');
  await page.getByRole('button', { name: 'Stop idle language servers (1)' }).click();
  await expect.poll(async () => (await state(page)).calls).toContain('lsp_stop');
});

test('opens a terminal (xterm loads under the frozen prototype)', async ({ page }) => {
  await openFolder(page);
  await page.keyboard.press('Control+`');
  await expect(page.locator('.xterm')).toBeVisible();
  await expect.poll(async () => (await state(page)).calls).toContain('terminal_create');
});

test('highlights C# (its grammar loads under the frozen prototype)', async ({ page }) => {
  await openFolder(page);
  await openFromExplorer(page, 'src', 'Program.cs');
  await expect(editor(page)).toContainText('public class Program');
  // The status bar names the language and does not report a failed grammar.
  await expect(page.locator('.statusbar')).toContainText('C#');
  await expect(page.locator('.statusbar')).not.toContainText('failed to load');
  await expect(editor(page).locator('span', { hasText: /^class$/ }).first()).toBeVisible();
});

test('searches the workspace as you type', async ({ page }) => {
  await openFolder(page);
  await page.getByRole('tab', { name: 'Search' }).click();
  const box = page.getByLabel('Search text');
  await box.fill('return');
  // No Enter: the search starts once typing pauses.
  await expect(page.locator('.search-view__summary')).toHaveText('2 results in 2 files');
  await expect(page.locator('.search-row--file')).toHaveCount(2);
  await page.locator('.search-row--match').first().click();
  await expect(editor(page)).toContainText('return');
  await box.fill('zzz-not-there');
  await expect(page.locator('.search-view__summary')).toHaveText('No results');
});

test('shows the Git Graph with branches, refs and commit details', async ({ page }) => {
  await page.goto('./?git=1');
  await openFolder(page);
  await page.keyboard.press('Control+Shift+G');
  await page.locator('[title="Git Graph"]').click();
  const graph = page.getByRole('region', { name: 'Git Graph' });
  await expect(graph.getByRole('option')).toHaveCount(5);
  await expect(graph.getByText('5 commits')).toBeVisible();
  // Refs: current branch, remote branch, local branch and tag.
  await expect(graph.locator('.git-ref.is-current', { hasText: 'main' })).toBeVisible();
  // origin/main is at the same commit, so it joins the main label (Git Graph: `main | origin`).
  await expect(graph.locator('.git-ref.is-current .git-ref__remote')).toHaveText('origin');
  await expect(graph.locator('.git-ref--tag', { hasText: 'v1.0' })).toBeVisible();
  // Two lanes: the merge opens a second column.
  const widths = await graph.locator('.git-graph__svg').first().getAttribute('width');
  expect(Number(widths)).toBeGreaterThan(30);
  // Details for the selected commit, then open a changed file.
  await graph.getByRole('option', { name: /Add greeting helper/ }).click();
  const details = page.getByRole('region', { name: 'Commit details' });
  await expect(details.getByText('3333333333333333333333333333333333333333')).toBeVisible();
  await expect(details.getByText('2 files changed')).toBeVisible();
  await expect(details.getByRole('button', { name: /old\.txt/ })).toBeDisabled();
  await details.getByRole('button', { name: /app\.ts/ }).click();
  await expect(graph).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'app.ts', selected: true })).toBeVisible();
  // Esc closes it.
  await page.locator('[title="Git Graph"]').click();
  await expect(page.getByRole('region', { name: 'Git Graph' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('region', { name: 'Git Graph' })).toHaveCount(0);
});

test('formats with the bundled Prettier when the project has none', async ({ page }) => {
  await openFolder(page);
  await openFromExplorer(page, 'src', 'app.ts');
  await editor(page).click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
  await page.keyboard.insertText("const  x={a:1,b:[1,2,3]}\nfunction f( a:number ){return a*2}\n");
  await page.getByRole('button', { name: 'Format' }).click();
  await expect(editor(page)).toContainText('const x = { a: 1, b: [1, 2, 3] };');
  await expect(editor(page)).toContainText('function f(a: number) {');
  // The keyboard shortcut works too, and invalid code is reported, not changed.
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
  await page.keyboard.insertText('const = ;');
  await editor(page).click();
  await page.keyboard.press('Shift+Alt+KeyF');
  await expect(page.locator('.popup')).toContainText('Format failed');
  await expect(editor(page)).toContainText('const = ;');
});

test('adds and kills terminals like VS Code', async ({ page }) => {
  await openFolder(page);
  await page.keyboard.press('Control+`');
  await expect(page.locator('.xterm')).toBeVisible();
  // One terminal: no list; New and Kill sit in the panel header.
  await expect(page.locator('.terminal-panel__tabs')).toHaveCount(0);
  await page.locator('.terminal-actions__new').click();
  const list = page.getByRole('tablist', { name: 'Terminals' });
  await expect(list.getByRole('tab')).toHaveCount(2);
  await expect(list.getByRole('tab', { name: /Terminal 2/, selected: true })).toBeVisible();
  // Kill from the list, then from the header.
  await page.getByRole('button', { name: 'Close Terminal 1' }).click();
  await expect(page.locator('.terminal-panel__tabs')).toHaveCount(0);
  await page.getByRole('button', { name: 'Kill Terminal' }).click();
  // The last one closes the panel; opening it again starts one, with no more clicks.
  await expect(page.getByRole('button', { name: 'Kill Terminal' })).toHaveCount(0);
  await page.keyboard.press('Meta+j');
  await expect(page.locator('.xterm')).toBeVisible();
});

test('Markdown opens as its preview; Preview | Source switch in place, keeping the scroll', async ({ page }) => {
  await openFolder(page);
  // Only Markdown files get the switch.
  await openFromExplorer(page, 'package.json');
  await expect(page.getByRole('group', { name: 'Markdown view' })).toHaveCount(0);
  // A long document, to scroll.
  await page.evaluate(() => {
    const parts = ['<h1 id="md-demo"><span data-line="1"></span>Demo</h1>'];
    for (let i = 0; i < 120; i++) parts.push(`<p><span data-line="${3 + i * 2}"></span>Paragraph ${i}</p>`);
    (window as any).__e2eMarkdownHtml = parts.join('');
    (window as any).__e2e.files.set(
      '/work/demo/README.md',
      ['# Demo', '', ...Array.from({ length: 120 }, (_, i) => [`Paragraph ${i}`, '']).flat()].join('\n'),
    );
  });
  await openFromExplorer(page, 'README.md');
  // The preview is the default; no side panel opens.
  const inPlace = page.locator('.editor-pane__preview');
  await expect(inPlace.getByRole('heading', { name: 'Demo' })).toBeVisible();
  await expect(page.locator('.shell__right')).toHaveCount(0);
  const preview = page.getByRole('button', { name: 'Preview', exact: true });
  const source = page.getByRole('button', { name: 'Source', exact: true });
  await expect(preview).toHaveAttribute('aria-pressed', 'true');
  await expect(source).toHaveAttribute('aria-pressed', 'false');
  // Little side padding: the text column uses most of the pane.
  const pad = await page.locator('.md-preview-wrap').evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
  expect(pad).toBeLessThanOrEqual(40);

  // Scrolled to paragraph 60, Source shows the same part of the file.
  await inPlace.getByText('Paragraph 60', { exact: true }).evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await source.click();
  await expect(inPlace).toHaveCount(0);
  await expect(source).toHaveAttribute('aria-pressed', 'true');
  await expect(editor(page).getByText('Paragraph 60', { exact: true })).toBeInViewport();
  await expect(editor(page).getByText('Paragraph 0', { exact: true })).not.toBeInViewport();
  // And back: the preview follows the source.
  await preview.click();
  await expect(inPlace.getByText('Paragraph 60', { exact: true })).toBeInViewport();
  // ⇧⌘V switches too; a tab switch keeps the preview's place.
  await page.keyboard.press('Meta+Shift+V');
  await expect(inPlace).toHaveCount(0);
  await page.keyboard.press('Meta+Shift+V');
  await expect(inPlace.getByRole('heading', { name: 'Demo' })).toBeAttached();
  await openFromExplorer(page, 'package.json');
  await page.getByRole('tab', { name: /README\.md/ }).click();
  await expect(inPlace.getByText('Paragraph 60', { exact: true })).toBeInViewport();
  // Right-click a Markdown file → Open Preview still works.
  await source.click();
  await page.locator('.tree-row', { has: page.locator('.tree-row__name', { hasText: /^README\.md$/ }) }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Open Preview' }).click();
  await expect(inPlace.getByRole('heading', { name: 'Demo' })).toBeVisible();
});

test('opening another folder while a project is open uses a new project tab and keeps this one', async ({ page }) => {
  await openFolder(page);
  await openFromExplorer(page, 'README.md');
  await page.keyboard.press('Meta+o');
  await expect.poll(() => page.evaluate(() => (window as any).__e2e.opened.at(-1))).toEqual({ cmd: 'pick_workspace', newTab: true });
  const strip = page.getByRole('tablist', { name: 'Open projects' });
  await expect(strip.getByRole('tab')).toHaveText(['demo', 'other-app']);
  await expect(strip.getByRole('tab', { name: 'other-app' })).toHaveAttribute('aria-selected', 'true');
  expect(await page.evaluate(() => (window as any).__e2e.newWindows)).toBe(0);
  // Nothing in this window changed: same project, same open file, no unsaved-changes prompt.
  await expect(page.getByRole('tab', { name: /README\.md/ })).toBeVisible();
  await expect(page.getByRole('treeitem', { name: 'src' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('clicking the open view\'s icon hides the sidebar and keeps the icons, like VS Code', async ({ page }) => {
  await openFolder(page);
  const panel = page.locator('.sidebar__card');
  const explorerTab = page.getByRole('tab', { name: 'Explorer' });
  await expect(explorerTab).toHaveAttribute('aria-selected', 'true');
  // Second click on the open view: the panel closes, the icon bar stays.
  await explorerTab.click();
  await expect(panel).toHaveCount(0);
  await expect(explorerTab).toBeVisible();
  await expect(explorerTab).toHaveAttribute('aria-selected', 'false');
  // Any icon opens the panel again, on that view.
  await page.getByRole('tab', { name: 'Search' }).click();
  await expect(panel.getByRole('heading', { name: 'Search' })).toBeVisible();
  // Switching views keeps it open; clicking the open one again closes it.
  await page.getByRole('tab', { name: 'Explorer' }).click();
  await expect(panel.getByRole('treeitem', { name: 'src' })).toBeVisible();
  await page.getByRole('tab', { name: 'Explorer' }).click();
  await expect(panel).toHaveCount(0);
  // ⌘B brings it back.
  await page.keyboard.press('Meta+b');
  await expect(panel.getByRole('treeitem', { name: 'src' })).toBeVisible();
});

test('the + menu opens a folder, clones a repository and lists recent projects', async ({ page }) => {
  await page.goto('./?recent');
  await openFolder(page);
  const openMenu = async (): Promise<void> => {
    await page.getByRole('button', { name: 'Open project' }).click();
    await expect(page.getByRole('menu')).toBeVisible();
  };
  await openMenu();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: /Open Folder…/ })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Clone Git Repository…' })).toBeVisible();
  await expect(menu.getByText('Recent Projects')).toBeVisible();
  // Recent projects; the ones open in a tab are marked.
  await expect(menu.getByRole('menuitem', { name: /backend-api/ })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /web-app/ })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /^demo\s*Open$/ })).toBeVisible();
  // A recent project opens in a new project tab while this one has a project.
  await menu.getByRole('menuitem', { name: /backend-api/ }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).__e2e.opened.at(-1)))
    .toEqual({ cmd: 'open_recent_project', id: 2, newTab: true });
  await expect(page.getByRole('tablist', { name: 'Open projects' }).getByRole('tab', { name: 'backend-api' })).toHaveAttribute('aria-selected', 'true');

  // Clone: a bad address is refused in the dialog; a good one goes to the backend (new tab).
  await openMenu();
  await page.getByRole('menuitem', { name: 'Clone Git Repository…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox').fill('not a url');
  await dialog.getByRole('textbox').press('Enter');
  await expect(dialog.getByText(/Enter a URL like/)).toBeVisible();
  await dialog.getByRole('textbox').fill('https://github.com/owner/repo.git');
  await dialog.getByRole('textbox').press('Enter');
  await expect
    .poll(() => page.evaluate(() => (window as any).__e2e.opened.at(-1)))
    .toEqual({ cmd: 'clone_repository', url: 'https://github.com/owner/repo.git', newTab: true });
  await expect(page.getByRole('tab', { name: /README|app\.ts/ })).toHaveCount(0);
  await expect(page.getByRole('treeitem', { name: 'src' })).toBeVisible();
});

test('creates a branch, and a branch from another branch or tag, like VS Code', async ({ page }) => {
  await page.goto('./?git=1');
  await openFolder(page);
  await page.keyboard.press('Control+Shift+G');
  const last = (): Promise<unknown> => page.evaluate(() => (window as any).__e2e.opened.at(-1));
  const nameDialog = page.getByRole('dialog').filter({ has: page.getByRole('textbox') }).last();

  // Branch picker: the two create actions are on top.
  await page.locator('.scm__branch-btn').click();
  const picker = page.getByRole('dialog', { name: 'Switch branch' });
  const options = picker.getByRole('option');
  await expect(options.nth(0)).toHaveText('+ Create new branch…');
  await expect(options.nth(1)).toHaveText('+ Create new branch from…');

  // Create new branch…: asks for a name (checked), creates from the current commit.
  await options.nth(0).click();
  await expect(page.getByText('Create Branch', { exact: true })).toBeVisible();
  await nameDialog.getByRole('textbox').fill('bad name');
  await nameDialog.getByRole('textbox').press('Enter');
  await expect(page.getByText('Branch names cannot contain spaces.')).toBeVisible();
  await nameDialog.getByRole('textbox').fill('feature/login');
  await nameDialog.getByRole('textbox').press('Enter');
  await expect.poll(last).toEqual({ cmd: 'git_create_branch', repo: '/work/demo', name: 'feature/login' });

  // Create new branch from…: branches (remote too) and tags, then the name.
  await page.locator('.scm__branch-btn').click();
  await page.getByRole('dialog', { name: 'Switch branch' }).getByRole('option', { name: '+ Create new branch from…' }).click();
  const from = page.getByRole('dialog', { name: 'Create branch from' });
  await expect(from.getByRole('option', { name: /origin\/release/ })).toBeVisible();
  await expect(from.getByRole('option', { name: /v1\.0\.0/ })).toBeVisible();
  await from.getByRole('textbox').fill('v1');
  await from.getByRole('textbox').press('Enter');
  await expect(page.getByText('Create Branch From “v1.0.0”')).toBeVisible();
  await nameDialog.getByRole('textbox').fill('hotfix');
  await nameDialog.getByRole('textbox').press('Enter');
  await expect.poll(last).toEqual({ cmd: 'git_create_branch', repo: '/work/demo', name: 'hotfix', from: 'v1.0.0' });

  // The same two actions are in Source Control's More menu.
  await page.getByRole('button', { name: 'More Actions' }).click();
  await page.getByRole('menuitem', { name: 'Create Branch From…' }).click();
  await page.getByRole('dialog', { name: 'Create branch from' }).getByRole('option', { name: /^develop/ }).click();
  await nameDialog.getByRole('textbox').fill('from-develop');
  await nameDialog.getByRole('textbox').press('Enter');
  await expect.poll(last).toEqual({ cmd: 'git_create_branch', repo: '/work/demo', name: 'from-develop', from: 'develop' });
  await page.getByRole('button', { name: 'More Actions' }).click();
  await expect(page.getByRole('menuitem', { name: 'Create Branch…' })).toBeVisible();
});

test('switches branch from the status bar and asks what to do with blocking changes', async ({ page }) => {
  await page.goto('./?git=1');
  await openFolder(page);
  const last = (): Promise<unknown> => page.evaluate(() => (window as any).__e2e.opened.at(-1));

  // Status bar branch opens the branch list, as in VS Code; a clean switch just happens.
  await page.getByRole('button', { name: 'Switch branch' }).click();
  const picker = page.getByRole('dialog', { name: 'Switch branch' });
  await picker.getByRole('option', { name: /origin\/release/ }).click();
  await expect.poll(last).toEqual({ cmd: 'git_checkout', repo: '/work/demo', name: 'origin/release', remote: true });
  await expect(picker).toHaveCount(0);

  // Blocked by local changes: VS Code's three choices.
  await page.getByRole('button', { name: 'Switch branch' }).click();
  await page.getByRole('dialog', { name: 'Switch branch' }).getByRole('option', { name: /^develop/ }).click();
  const ask = page.getByRole('dialog', { name: 'Your local changes would be overwritten by checkout.' });
  await expect(ask.getByRole('button', { name: 'Stash & Checkout' })).toBeVisible();
  await expect(ask.getByRole('button', { name: 'Migrate Changes' })).toBeVisible();
  await expect(ask.getByRole('button', { name: 'Force Checkout' })).toBeVisible();
  await ask.getByRole('button', { name: 'Migrate Changes' }).click();
  await expect.poll(last).toEqual({ cmd: 'git_checkout', repo: '/work/demo', name: 'develop', remote: false, mode: 'migrate' });

  // Force asks once more before throwing changes away; Cancel does nothing.
  await page.getByRole('button', { name: 'Switch branch' }).click();
  await page.getByRole('dialog', { name: 'Switch branch' }).getByRole('option', { name: /^develop/ }).click();
  await ask.getByRole('button', { name: 'Force Checkout' }).click();
  const sure = page.getByRole('dialog', { name: 'Discard your local changes?' });
  await sure.getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(last).toEqual({ cmd: 'git_checkout', repo: '/work/demo', name: 'develop', remote: false });
  await page.getByRole('button', { name: 'Switch branch' }).click();
  await page.getByRole('dialog', { name: 'Switch branch' }).getByRole('option', { name: /^develop/ }).click();
  await ask.getByRole('button', { name: 'Stash & Checkout' }).click();
  await expect.poll(last).toEqual({ cmd: 'git_checkout', repo: '/work/demo', name: 'develop', remote: false, mode: 'stash' });
});

test('opens images in a viewer tab with zoom and details', async ({ page }) => {
  await openFolder(page);
  await openFromExplorer(page, 'assets', 'logo.png');
  await expect(page.getByRole('tab', { name: /logo\.png/, selected: true })).toBeVisible();
  const viewer = page.getByRole('region', { name: 'Image logo.png' });
  await expect(viewer.locator('img')).toBeVisible();
  await expect(viewer.getByText('48 × 32')).toBeVisible();
  await expect(viewer.getByText('PNG')).toBeVisible();
  // Small images show at their size (100%); zoom in, back to 1:1, then Fit.
  await expect(viewer.locator('.image-view__pct')).toHaveText('100%');
  await viewer.getByRole('button', { name: 'Zoom in' }).click();
  await expect(viewer.locator('.image-view__pct')).toHaveText('125%');
  await expect(viewer.locator('img')).toHaveAttribute('width', '60');
  await viewer.getByRole('button', { name: '1:1' }).click();
  await expect(viewer.locator('.image-view__pct')).toHaveText('100%');
  // Switching to a text file and back keeps both working; closing the tab removes the viewer.
  await openFromExplorer(page, 'README.md');
  await expect(viewer).toHaveCount(0);
  await page.getByRole('tab', { name: /logo\.png/ }).click();
  await expect(viewer.locator('img')).toBeVisible();
  await page.getByRole('button', { name: 'Close logo.png' }).click();
  await expect(viewer).toHaveCount(0);
});

test('Source Control shows a failed status read and recovers with Try Again', async ({ page }) => {
  await page.goto('./?git=1&gitfail');
  await openFolder(page);
  await page.keyboard.press('Control+Shift+G');
  await expect(page.getByRole('alert').filter({ hasText: 'Could not read the Git status' })).toBeVisible();
  await expect(page.getByText('index.lock exists')).toBeVisible();
  await page.evaluate(() => {
    (window as any).__e2e.git.fail = false;
  });
  await page.getByRole('button', { name: 'Try Again' }).click();
  await expect(page.locator('.scm').getByText('util.py')).toBeVisible();
});

test('opens a diff as a tab and discards or reverts changes like VS Code', async ({ page }) => {
  await page.goto('./?git=1');
  await openFolder(page);
  await openFromExplorer(page, 'README.md');
  await page.keyboard.press('Control+Shift+G');
  const scm = page.locator('.scm');
  await scm.locator('.scm__row', { hasText: 'util.py' }).click();
  // The diff is a tab next to the open file; picking the file tab puts the file in front.
  const diffTab = page.getByRole('tab', { name: /util\.py.*Working Tree/ });
  await expect(diffTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('region', { name: 'Diff of src/util.py' })).toBeVisible();
  await page.getByRole('tab', { name: /README\.md/ }).click();
  await expect(page.getByRole('region', { name: 'Diff of src/util.py' })).toBeHidden();
  await diffTab.click();
  // Revert Block writes the index version back to the file.
  await page.getByRole('button', { name: 'Revert Block' }).first().click();
  await expect.poll(() => page.evaluate(() => (window as any).__e2e.files.get('/work/demo/src/util.py'))).toBe(
    'def greet(name):\n    return "hi " + name\n',
  );
  await expect(scm.locator('.scm__row', { hasText: 'util.py' })).toHaveCount(0);
  // Discard Changes asks first, then restores the file.
  await scm.locator('.scm__row', { hasText: 'package.json' }).hover();
  await page.getByRole('button', { name: 'Discard changes in package.json' }).click();
  await expect(page.getByRole('dialog', { name: /Discard changes in “package\.json”/ })).toBeVisible();
  await page.getByRole('button', { name: 'Discard File' }).click();
  await expect(scm.locator('.scm__row')).toHaveCount(0);
  await expect(page.getByText('No changes', { exact: true })).toBeVisible();
  await expect(page.getByText('Your working tree is clean.')).toBeVisible();
});

test('replaces every search match with one click', async ({ page }) => {
  await openFolder(page);
  await page.getByRole('tab', { name: 'Search' }).click();
  await page.getByLabel('Search text').fill('return');
  await expect(page.locator('.search-view__summary')).toHaveText('2 results in 2 files');
  await page.getByRole('button', { name: 'Toggle Replace' }).click();
  await page.getByLabel('Replace text').fill('yield');
  // The results preview the change.
  await expect(page.locator('.search-row__new').first()).toHaveText('yield');
  await page.getByRole('button', { name: 'Replace All' }).click();
  await expect(page.getByRole('dialog', { name: /Replace 2 occurrences across 2 files with “yield”/ })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Replace All' }).click();
  await expect(page.locator('.search-view__summary')).toHaveText('No results');
  const files = await page.evaluate(() => {
    const f = (window as any).__e2e.files as Map<string, string>;
    return [f.get('/work/demo/src/app.ts'), f.get('/work/demo/src/util.py')];
  });
  expect(files[0]).toContain('  yield a + b;');
  expect(files[1]).toContain('    yield f"hi {name}"');
});

test('shows the selection on the current line after a double-click', async ({ page }) => {
  await openFolder(page);
  await openFromExplorer(page, 'src', 'app.ts');
  await editor(page).getByText('export function add').dblclick({ position: { x: 4, y: 6 } });
  const sel = page.locator('.cm-selectionBackground').first();
  await expect(sel).toBeVisible();
  // The current line is translucent, so the selection under it shows through.
  const bg = await page.locator('.cm-activeLine').first().evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bg).toMatch(/rgba?\(.*,\s*0?\.\d+\)|\/ 0?\.\d+\)/);
});

test('source control works like VS Code: groups, menus and the commit button', async ({ page }) => {
  await page.goto('./?git=1');
  await openFolder(page);
  await page.keyboard.press('Control+Shift+G');
  const scm = page.locator('.scm');
  await expect(scm.locator('.scm__row')).toHaveCount(2);
  await expect(scm.locator('.scm__branch-name')).toHaveText('main');
  await expect(page.getByRole('button', { name: /Sync Changes, 0 to pull, 0 to push/ })).toBeVisible();
  // The main button commits while there are changes; its menu has the other commit actions.
  await expect(scm.locator('.scm__main')).toHaveText('Commit');
  await page.getByRole('button', { name: 'More commit actions' }).click();
  for (const item of ['Commit & Push', 'Commit & Sync', 'Commit (Amend)', 'Undo Last Commit'])
    await expect(page.getByRole('menuitem', { name: item, exact: true })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Commit (Amend)' }).click();
  await expect(scm.locator('.scm__main')).toHaveText('Amend Commit');
  await page.getByRole('button', { name: 'Cancel amend' }).click();
  await expect(scm.locator('.scm__main')).toHaveText('Commit');
  // More Actions menu.
  await page.getByRole('button', { name: 'More Actions' }).click();
  for (const item of ['Pull', 'Push', 'Fetch', 'Stash (Include Untracked)', 'Pop Latest Stash'])
    await expect(page.getByRole('menuitem', { name: item, exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  // Groups collapse; rows have a right-click menu.
  await scm.locator('.scm__group-head', { hasText: 'Changes' }).click();
  await expect(scm.locator('.scm__row')).toHaveCount(0);
  await scm.locator('.scm__group-head', { hasText: 'Changes' }).click();
  await scm.locator('.scm__row', { hasText: 'util.py' }).click({ button: 'right' });
  for (const item of ['Open Changes', 'Open File', 'Stage Changes', 'Discard Changes', 'Reveal in Explorer', 'Copy Relative Path'])
    await expect(page.getByRole('menuitem', { name: item, exact: true })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Open Changes' }).click();
  await expect(scm.locator('.scm__row.is-open', { hasText: 'util.py' })).toBeVisible();
});

test('POSTMAN (API testing) loads only when turned on, and sends, saves and reuses requests', async ({ page }) => {
  const apiFiles: string[] = [];
  page.on('request', (r) => {
    if (/ApiClient/.test(r.url())) apiFiles.push(r.url());
  });
  await page.goto('./?git=1');
  await openFolder(page);
  const sent = (): Promise<{ url: string; method: string; headers: [string, string][]; body: unknown }> =>
    page.evaluate(() => (window as any).__e2e.opened.filter((o: any) => o.cmd === 'http_send').at(-1).request);

  // Off: no API code is loaded and there is no API icon.
  await expect(page.locator('.sidebar__tab[data-view="api"]')).toHaveCount(0);
  expect(apiFiles).toEqual([]);

  // On: the view opens (its chunk loads now).
  await page.getByRole('switch', { name: 'POSTMAN' }).click();
  const view = page.getByRole('region', { name: 'POSTMAN' });
  await expect(view).toBeVisible();
  expect(apiFiles.length).toBeGreaterThan(0);

  // Environment with a variable.
  await view.getByRole('button', { name: 'Manage environments' }).click();
  await view.getByRole('button', { name: 'New Environment' }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('Local');
  await page.getByRole('dialog').getByRole('textbox').press('Enter');
  const vars = view.getByRole('table', { name: /Variables of Local/ });
  await vars.getByRole('textbox', { name: 'Variable' }).last().fill('baseUrl');
  await vars.getByRole('textbox', { name: 'Value' }).first().fill('https://api.example.com');
  await expect(view.getByRole('combobox', { name: 'Environment' })).toHaveValue(/.+/);

  // URL with query and path parameters: the tables follow the URL.
  await view.getByRole('textbox', { name: 'Request URL' }).fill('{{baseUrl}}/users/:id?page=2');
  const query = view.getByRole('table', { name: 'Query parameters' });
  await expect(query.getByRole('textbox', { name: 'Key' }).first()).toHaveValue('page');
  await view.getByRole('table', { name: 'Path variables' }).getByRole('textbox', { name: 'Value' }).fill('42');
  // ...and the URL follows the table.
  await query.getByRole('textbox', { name: 'Key' }).last().fill('q');
  await query.getByRole('textbox', { name: 'Value' }).nth(1).fill('a b');
  await expect(view.getByRole('textbox', { name: 'Request URL' })).toHaveValue('{{baseUrl}}/users/:id?page=2&q=a b');

  // Header, bearer auth, JSON body, POST.
  await view.getByRole('tab', { name: 'Headers' }).click();
  await view.getByRole('table', { name: 'Headers' }).getByRole('textbox', { name: 'Header' }).last().fill('X-Trace');
  await view.getByRole('table', { name: 'Headers' }).getByRole('textbox', { name: 'Value' }).first().fill('t1');
  await view.getByRole('tab', { name: 'Authorization' }).click();
  await view.getByRole('combobox', { name: 'Auth type' }).selectOption('bearer');
  await view.getByRole('textbox', { name: 'Token' }).fill('secret');
  await view.getByRole('tab', { name: /^Body/ }).first().click();
  await view.getByRole('radio', { name: 'raw' }).check();
  await view.getByRole('textbox', { name: 'Request body' }).fill('{"name":"Ann"}');
  await view.getByRole('button', { name: 'Beautify' }).click();
  await expect(view.getByRole('textbox', { name: 'Request body' })).toContainText('"name": "Ann"');
  await view.getByRole('combobox', { name: 'Method' }).selectOption('POST');
  await view.getByRole('button', { name: 'Send', exact: true }).click();

  const req = await sent();
  expect(req.method).toBe('POST');
  expect(req.url).toBe('https://api.example.com/users/42?page=2&q=a%20b');
  expect(req.headers).toEqual([
    ['X-Trace', 't1'],
    ['Authorization', 'Bearer secret'],
    ['Content-Type', 'application/json'],
  ]);
  expect(req.body).toEqual({ kind: 'text', text: '{\n  "name": "Ann"\n}' });

  // Response: status, time, size, pretty JSON, headers.
  const res = view.getByRole('region', { name: 'Response' });
  await expect(res.getByText('200 OK')).toBeVisible();
  await expect(res.getByText('42 ms')).toBeVisible();
  await expect(res.getByRole('textbox', { name: 'Response body' })).toContainText('"method": "POST"');
  await res.getByRole('tab', { name: /Headers/ }).click();
  await expect(res.getByText('x-request-id')).toBeVisible();

  // History has it; Save puts it in a collection.
  await view.getByRole('tab', { name: 'History' }).click();
  await expect(view.locator('.api-tree__status').first()).toHaveText('200');
  await view.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('dialog').getByRole('textbox').fill('Create user');
  await page.getByRole('dialog').getByRole('textbox').press('Enter');
  await view.getByRole('tab', { name: 'Collections' }).click();
  await expect(view.getByRole('button', { name: /POST\s*Create user/ })).toBeVisible();
  await expect(view.locator('.api-tabs__dirty')).toHaveCount(0);

  // Errors and cancelling.
  await view.getByRole('button', { name: 'New request', exact: true }).click();
  await view.getByRole('textbox', { name: 'Request URL' }).fill('localhost:9/down');
  await view.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(view.getByRole('alert')).toContainText('Could not connect to http://localhost:9/down');
  await view.getByRole('textbox', { name: 'Request URL' }).fill('http://localhost/slow');
  await view.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(view.getByText('Sending request…')).toBeVisible();
  await view.getByRole('region', { name: 'Response' }).getByRole('button', { name: 'Cancel' }).click();
  await expect(view.getByText('Request cancelled')).toBeVisible();
  expect(await page.evaluate(() => (window as any).__e2e.opened.some((o: any) => o.cmd === 'http_cancel'))).toBe(true);

  // The activity-bar icon hides and shows the view; opening a file brings the editor forward.
  await page.locator('.sidebar__tab[data-view="api"]').click();
  await expect(view).toHaveCount(0);
  await page.locator('.sidebar__tab[data-view="api"]').click();
  await expect(view).toBeVisible();
  await openFromExplorer(page, 'README.md');
  await expect(view).toHaveCount(0);

  // Off: the view and its icon are gone; saved collections come back when it is turned on again.
  await page.getByRole('switch', { name: 'POSTMAN' }).click();
  await expect(page.locator('.sidebar__tab[data-view="api"]')).toHaveCount(0);
  await page.waitForTimeout(500); // saves are debounced
  await page.getByRole('switch', { name: 'POSTMAN' }).click();
  await expect(view.getByRole('button', { name: /POST\s*Create user/ })).toBeVisible();
});

test('project tabs: switch, close, reorder, overflow list and shortcuts, like Chrome', async ({ page }) => {
  await page.goto('./?tabs=8');
  await openFolder(page);
  const strip = page.getByRole('tablist', { name: 'Open projects' });
  const opened = (): Promise<unknown> => page.evaluate(() => (window as any).__e2e.opened.at(-1));
  await expect(strip.getByRole('tab')).toHaveCount(9);
  // The project opened here is the active tab, with a folder icon, its name and a close button.
  const demo = strip.getByRole('tab', { name: 'demo' });
  await expect(demo).toHaveAttribute('aria-selected', 'true');
  await expect(demo.getByRole('button', { name: 'Close demo' })).toBeVisible();

  // Too many to fit: the list button shows them all and switches.
  await page.getByRole('button', { name: 'All open projects' }).click();
  await page.getByRole('menuitem', { name: /project-9/ }).click();
  await expect.poll(opened).toEqual({ cmd: 'project_tab_switch', label: 'main-p9' });
  await expect(strip.getByRole('tab', { name: 'project-9' })).toHaveAttribute('aria-selected', 'true');
  await expect(strip.getByRole('tab', { name: 'project-9' })).toBeInViewport();

  // Click switches; ⌘⌥← / → move between tabs.
  await strip.getByRole('tab', { name: 'project-2' }).click();
  await expect.poll(opened).toEqual({ cmd: 'project_tab_switch', label: 'main-p2' });
  await page.keyboard.press('Meta+Alt+ArrowRight');
  await expect.poll(opened).toEqual({ cmd: 'project_tab_switch', label: 'main-p3' });
  await page.keyboard.press('Meta+Alt+ArrowLeft');
  await expect.poll(opened).toEqual({ cmd: 'project_tab_switch', label: 'main-p2' });

  // × and middle click close (the tab's own page asks about unsaved work first).
  await strip.getByRole('button', { name: 'Close project-4' }).click({ force: true });
  await expect.poll(opened).toEqual({ cmd: 'project_tab_close', label: 'main-p4' });
  await strip.getByRole('tab', { name: 'project-5' }).click({ button: 'middle' });
  await expect.poll(opened).toEqual({ cmd: 'project_tab_close', label: 'main-p5' });
  // Right-click menu.
  await strip.getByRole('tab', { name: 'project-6' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Close\b/ }).first().click();
  await expect.poll(opened).toEqual({ cmd: 'project_tab_close', label: 'main-p6' });

  // Drag to reorder (two tabs in view: the strip scrolls smoothly, which would move a target).
  await strip.evaluate((el) => {
    el.style.scrollBehavior = 'auto';
    el.scrollLeft = 0;
  });
  await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBe(0);
  await expect(strip.getByRole('tab', { name: 'project-2' })).toBeInViewport({ ratio: 1 });
  await strip.getByRole('tab', { name: 'project-3' }).dragTo(strip.getByRole('tab', { name: 'project-2' }), { targetPosition: { x: 5, y: 10 } });
  await expect.poll(opened).toMatchObject({ cmd: 'project_tab_move', label: 'main-p3' });
});

test('each project reopens with the files it had open', async ({ page }) => {
  await page.goto('./?session');
  await openFolder(page);
  // Restored in order, the one in front last; a file that is gone is skipped quietly.
  await expect(page.getByRole('tab', { name: /README\.md/ })).toBeVisible();
  await expect(page.getByRole('tab', { name: /app\.ts/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: /gone\.txt/ })).toHaveCount(0);
  // Changes are remembered for next time.
  await page.getByRole('tab', { name: /README\.md/ }).click();
  await expect
    .poll(() => page.evaluate(() => JSON.parse((window as any).__e2e.kv.get('session.files.1') ?? 'null')?.active))
    .toBe('/work/demo/README.md');
});

test('the bottom panel opens with ⌃` or by dragging up its divider under the editor', async ({ page }) => {
  await openFolder(page);
  const panel = page.getByRole('region', { name: 'Bottom panel' });
  // No top-bar button for it any more; a divider with a grip sits under the editor instead.
  await expect(page.locator('.topbar').getByRole('button', { name: 'Panel', exact: true })).toHaveCount(0);
  await expect(panel).toHaveCount(0);
  const pull = page.getByRole('separator', { name: 'Pull up the bottom panel' });
  await expect(pull).toBeVisible();
  const box = (await pull.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  // A click alone opens nothing.
  await pull.click();
  await expect(panel).toHaveCount(0);
  // Dragging it up pulls the panel open, at the height where it is let go.
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 120, { steps: 4 });
  await expect(panel).toBeVisible();
  await page.mouse.move(x, y - 260, { steps: 6 });
  await page.mouse.up();
  const height = (await panel.boundingBox())!.height;
  expect(height).toBeGreaterThan(220);
  expect(height).toBeLessThan(300);
  await expect(pull).toHaveCount(0);
  // Hide it from its header; Control + drag works too; ⌃` brings it back with the terminal.
  await panel.getByRole('button', { name: 'Hide Panel' }).click();
  await expect(panel).toHaveCount(0);
  await page.keyboard.down('Control');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 200, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up('Control');
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Hide Panel' }).click();
  await page.keyboard.press('Control+`');
  await expect(panel).toBeVisible();
  await expect(page.locator('.xterm')).toBeVisible();
});

test('⌘F opens a VS Code-style find widget: count, options, previous / next, replace', async ({ page }) => {
  await openFolder(page);
  await openFromExplorer(page, 'src', 'app.ts');
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+Home');
  const textTop = async (): Promise<number> => (await editor(page).boundingBox())!.y;
  const before = await textTop();
  await page.keyboard.press('ControlOrMeta+f');
  const widget = page.getByRole('search', { name: 'Find and replace' });
  const find = widget.getByRole('textbox', { name: 'Find' });
  const count = widget.locator('.fw-count');
  await expect(widget).toBeVisible();
  await expect(find).toBeFocused();
  // It floats over the editor: the text does not move.
  expect(await textTop()).toBe(before);
  // Typing jumps to the first match; Enter / ⇧Enter step through them.
  await find.fill('number');
  await expect(count).toHaveText('1 of 3');
  await page.keyboard.press('Enter');
  await expect(count).toHaveText('2 of 3');
  await page.keyboard.press('Shift+Enter');
  await expect(count).toHaveText('1 of 3');
  await widget.getByRole('button', { name: 'Next Match' }).click();
  await expect(count).toHaveText('2 of 3');
  // Options sit inside the input and toggle.
  const matchCase = widget.getByRole('button', { name: 'Match Case' });
  // Typing keeps the current match while it still matches, as VS Code does.
  await find.fill('NUMBER');
  await expect(count).toHaveText('2 of 3');
  await matchCase.click();
  await expect(matchCase).toHaveAttribute('aria-pressed', 'true');
  await expect(count).toHaveText('No results');
  await expect(widget).toHaveClass(/has-none/);
  await matchCase.click();
  const word = widget.getByRole('button', { name: 'Match Whole Word' });
  await find.fill('numb');
  await expect(count).toHaveText('2 of 3');
  await word.click();
  await expect(count).toHaveText('No results');
  await word.click();
  const regex = widget.getByRole('button', { name: 'Use Regular Expression' });
  await regex.click();
  await find.fill('n\\w+r');
  await expect(count).toHaveText('2 of 3');
  await find.fill('(');
  await expect(find).toHaveClass(/is-invalid/);
  await regex.click();
  // ⌥⌘F shows the replace row; Replace changes one, Replace All the rest.
  await find.fill('number');
  await expect(widget.getByRole('textbox', { name: 'Replace' })).toBeHidden();
  await page.keyboard.press('ControlOrMeta+Alt+f');
  const replace = widget.getByRole('textbox', { name: 'Replace' });
  await expect(replace).toBeFocused();
  await expect(widget.getByRole('button', { name: 'Toggle Replace' })).toHaveAttribute('aria-expanded', 'true');
  await replace.fill('int');
  await widget.getByRole('button', { name: 'Replace', exact: true }).click();
  await expect(count).toHaveText(/of 2$/);
  await widget.getByRole('button', { name: 'Replace All' }).click();
  await expect(count).toHaveText('No results');
  await expect(editor(page)).toContainText('add(a: int, b: int): int');
  // Escape closes it and returns to the text.
  await page.keyboard.press('Escape');
  await expect(widget).toHaveCount(0);
  await expect(editor(page)).toBeFocused();
});

test('file tabs: + makes a new file, the tab menu closes others / to the right / all, and trashing a file closes its tab', async ({ page }) => {
  await openFolder(page);
  await openFromExplorer(page, 'src', 'app.ts');
  await openFromExplorer(page, 'util.py');
  await openFromExplorer(page, 'README.md');
  const tabs = page.locator('.tabbar .tab');
  await expect(tabs).toHaveCount(3);

  // + after the last tab: a new file next to the active one (README.md is at the root).
  await page.getByRole('button', { name: 'New File' }).click();
  const dialog = page.getByRole('dialog', { name: 'New File' });
  await dialog.getByRole('textbox').fill('notes.ts');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { name: 'notes.ts', selected: true })).toBeVisible();
  await expect(tabs).toHaveCount(4);
  // Next to a file in src/, the dialog says where it goes.
  await page.getByRole('tab', { name: 'app.ts' }).click();
  await page.getByRole('button', { name: 'New File' }).click();
  await expect(page.getByRole('dialog', { name: 'New File in src' })).toBeVisible();
  await page.keyboard.press('Escape');

  // Right-click a tab: Close to the Right, then Close Others.
  await page.getByRole('tab', { name: 'util.py' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Close to the Right/ }).click();
  await expect(tabs).toHaveCount(2);
  await page.getByRole('tab', { name: 'app.ts' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Close Others/ }).click();
  await expect(tabs).toHaveCount(1);
  await expect(page.getByRole('tab', { name: 'app.ts', selected: true })).toBeVisible();

  // Moving a file to the Trash from the Explorer closes its tab.
  await page.locator('.tree-row', { has: page.locator('.tree-row__name', { hasText: /^app\.ts$/ }) }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move to Trash' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Move to Trash' }).click();
  await expect(tabs).toHaveCount(0);

  // Close All.
  await openFromExplorer(page, 'util.py');
  await openFromExplorer(page, 'README.md');
  await page.getByRole('tab', { name: 'README.md' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Close All/ }).click();
  await expect(tabs).toHaveCount(0);
});

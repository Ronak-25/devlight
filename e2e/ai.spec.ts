// Claude in DevLite: the chat panel (Ask and Agent), Apply from a reply, ⌘K inline edit and
// suggestions while typing, against the mocked backend in e2e/harness.ts (no real requests).
import { expect, test, type Page } from '@playwright/test';

interface AiState {
  credential: string;
  requests: Record<string, unknown>[];
}
interface E2eState {
  calls: string[];
  writes: { path: string; content: string }[];
  unknown: Set<string>;
  ai: AiState;
}

const state = (page: Page) =>
  page.evaluate(() => {
    const s = (window as unknown as { __e2e: E2eState }).__e2e;
    return { calls: [...s.calls], writes: [...s.writes], unknown: [...s.unknown], requests: [...s.ai.requests] };
  });

const errors: string[] = [];

test.beforeEach(async ({ page }) => {
  errors.length = 0;
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
});

test.afterEach(async ({ page }) => {
  expect((await state(page)).unknown).toEqual([]);
  expect(errors).toEqual([]);
});

async function openFolder(page: Page, query = ''): Promise<void> {
  await page.goto(`./${query}`);
  await page.getByRole('button', { name: 'Open Folder…' }).click();
  await expect(page.getByRole('treeitem', { name: 'src' })).toBeVisible();
}

async function openAppTs(page: Page): Promise<void> {
  for (const name of ['src', 'app.ts']) {
    await page.locator('.tree-row', { has: page.locator('.tree-row__name', { hasText: new RegExp(`^${name.replace('.', '\\.')}$`) }) }).click();
  }
  await expect(page.getByRole('tab', { name: 'app.ts', selected: true })).toBeVisible();
}

const editor = (page: Page) => page.locator('.cm-content').first();
const panel = (page: Page) => page.locator('.ai-panel');
const composer = (page: Page) => page.getByRole('textbox', { name: 'Message to Claude' });

test('without a credential, the panel explains how to connect, then takes a key', async ({ page }) => {
  await openFolder(page, '?claude=none');
  await page.getByRole('button', { name: 'Claude', exact: true }).click();
  const settings = page.locator('.ai-settings');
  await expect(settings).toContainText('ant auth login');
  await expect(settings).toContainText('Not set up yet');
  const key = page.getByLabel('Claude API key');
  await key.fill('not-a-key');
  await page.getByRole('button', { name: 'Save Key' }).click();
  await expect(page.getByRole('alert')).toContainText('Keys start with sk-ant-');
  await key.fill('sk-ant-e2e-test-value');
  await page.getByRole('button', { name: 'Save Key' }).click();
  await expect(composer(page)).toBeVisible();
  await expect((await state(page)).calls).toContain('ai_set_key');
});

test('Ask: ⌘L opens the chat; the reply streams, with the open file attached, and Apply edits after review', async ({ page }) => {
  await openFolder(page);
  await openAppTs(page);
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+l');
  await expect(composer(page)).toBeFocused();
  await expect(page.getByRole('tab', { name: 'Claude', selected: true })).toBeVisible();
  await expect(panel(page).locator('.ai-composer__chips')).toContainText('app.ts');

  await composer(page).fill('Write a subtract function');
  await composer(page).press('Enter');
  const reply = panel(page).locator('.ai-msg--assistant').last();
  await expect(reply).toContainText('It returns the difference.');
  await expect(reply.locator('.ai-code__lang')).toHaveText('src/app.ts');
  await expect(panel(page).locator('.ai-msg--user .ai-chip')).toHaveText('src/app.ts');
  const chat = (await state(page)).requests.find((r) => r.kind === 'chat') as { mode: string; attached: { label: string; text: string }[] };
  expect(chat.mode).toBe('ask');
  expect(chat.attached).toEqual([{ label: 'src/app.ts', text: expect.stringContaining('export function add') }]);

  // Apply: a diff to review first, then the editor has the change, unsaved.
  await reply.getByRole('button', { name: 'Apply' }).click();
  const review = reply.locator('.ai-review');
  await expect(review).toContainText('Changes to');
  await expect(review.locator('.ai-diff__line.is-add').first()).toContainText('export function sub');
  await review.getByRole('button', { name: 'Accept' }).click();
  await expect(reply.locator('.ai-review__done')).toContainText('Applied to src/app.ts');
  await expect(editor(page)).toContainText('return a - b;');
  await expect(page.locator('.tab.is-active.is-dirty')).toBeVisible();
  expect((await state(page)).writes).toEqual([]);
});

test('Agent: an edit waits for approval and is written only when accepted', async ({ page }) => {
  await openFolder(page);
  await page.getByRole('button', { name: 'Claude', exact: true }).click();
  await page.getByRole('radio', { name: 'Agent' }).click();
  await composer(page).fill('Make add add zero');
  await composer(page).press('Enter');
  const tool = panel(page).locator('.ai-tool');
  await expect(tool).toContainText('Edit src/app.ts');
  await expect(tool).toContainText('Waiting for you');
  await expect(tool.locator('.ai-diff__line.is-add')).toContainText('return a + b + 0;');
  expect((await state(page)).writes).toEqual([]);
  await tool.getByRole('button', { name: 'Accept' }).click();
  await expect(tool).toContainText('Done');
  await expect(panel(page).locator('.ai-msg--assistant').last()).toContainText('now adds zero');
  const { writes, calls } = await state(page);
  expect(calls).toContain('ai_decide');
  expect(writes).toEqual([{ path: '/work/demo/src/app.ts', content: expect.stringContaining('a + b + 0') }]);
});

test('Agent: a rejected edit changes nothing', async ({ page }) => {
  await openFolder(page);
  await page.getByRole('button', { name: 'Claude', exact: true }).click();
  await page.getByRole('radio', { name: 'Agent' }).click();
  await composer(page).fill('Make add add zero');
  await composer(page).press('Enter');
  const tool = panel(page).locator('.ai-tool');
  await tool.getByRole('button', { name: 'Reject' }).click();
  await expect(tool).toContainText('Skipped');
  await expect(panel(page).locator('.ai-msg--assistant').last()).toContainText('left it unchanged');
  expect((await state(page)).writes).toEqual([]);
});

test('Stop ends a reply; New Chat clears the conversation', async ({ page }) => {
  await openFolder(page);
  await page.getByRole('button', { name: 'Claude', exact: true }).click();
  await composer(page).fill('Tell me something slow');
  await composer(page).press('Enter');
  await expect(panel(page).locator('.ai-msg--assistant')).toContainText('word');
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(panel(page).locator('.ai-msg__stop')).toHaveText('Stopped.');
  await expect(page.getByRole('button', { name: 'Send' })).toBeVisible();
  await page.getByRole('button', { name: 'New Chat' }).click();
  await expect(panel(page).locator('.ai-msg')).toHaveCount(0);
  await expect(panel(page)).toContainText('Ask Claude about your code');
});

test('Preview and Claude share the right panel as tabs', async ({ page }) => {
  await openFolder(page);
  await page.getByRole('button', { name: 'Claude', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Claude', selected: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Preview' }).click();
  await expect(page.getByRole('tab', { name: 'Preview', selected: true })).toBeVisible();
  await expect(composer(page)).toHaveCount(0);
  // The Claude button switches back to the chat, then closes the panel.
  await page.getByRole('button', { name: 'Claude', exact: true }).click();
  await expect(composer(page)).toBeVisible();
  await page.getByRole('button', { name: 'Claude', exact: true }).click();
  await expect(page.locator('.shell__right')).toHaveCount(0);
});

test('⌘K rewrites the selection after review, and ⌘Z undoes it', async ({ page }) => {
  await openFolder(page);
  await openAppTs(page);
  await editor(page).getByText('return a + b;').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.press('ControlOrMeta+k');
  const box = page.getByRole('textbox', { name: 'Instruction for Claude' });
  await expect(box).toBeFocused();
  await box.fill('add a comment');
  await box.press('Enter');
  await expect(page.locator('.cm-ai-insert')).toContainText('// add a comment');
  await expect(page.locator('.cm-ai-del-line')).toHaveCount(1);
  const edit = (await state(page)).requests.find((r) => r.kind === 'edit') as { selection: string; instruction: string };
  expect(edit.selection).toBe('return a + b;');
  await page.locator('.cm-ai-prompt').getByRole('button', { name: 'Accept' }).click();
  await expect(page.locator('.cm-ai-prompt')).toHaveCount(0);
  await expect(editor(page)).toContainText('// add a comment');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(editor(page)).not.toContainText('// add a comment');
});

test('⌘K: Esc closes the box without changes', async ({ page }) => {
  await openFolder(page);
  await openAppTs(page);
  await editor(page).getByText('return a + b;').click();
  await page.keyboard.press('ControlOrMeta+k');
  const box = page.getByRole('textbox', { name: 'Instruction for Claude' });
  await expect(box).toBeFocused();
  await box.press('Escape');
  await expect(page.locator('.cm-ai-prompt')).toHaveCount(0);
  await expect(page.locator('.tab.is-active.is-dirty')).toHaveCount(0);
});

test('suggestions while typing: off by default; when on, Tab accepts the ghost text', async ({ page }) => {
  await openFolder(page);
  await openAppTs(page);
  await editor(page).getByText('return a + b;').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('const x = ');
  await page.waitForTimeout(700);
  expect((await state(page)).requests.filter((r) => r.kind === 'complete')).toEqual([]);

  // Turn them on in Claude's settings.
  await page.getByRole('button', { name: 'Claude', exact: true }).click();
  await page.getByRole('button', { name: 'Claude Settings' }).click();
  await page.getByLabel('Suggest code while typing').check();
  await page.getByRole('button', { name: 'Back to Chat' }).click();

  await editor(page).getByText('const x =').click();
  await page.keyboard.press('End');
  await page.keyboard.type('y');
  await page.keyboard.press('Backspace');
  await page.keyboard.type(' ');
  await expect(page.locator('.cm-ai-ghost')).toHaveText('subtract(a, b);');
  const complete = (await state(page)).requests.find((r) => r.kind === 'complete') as { before: string; model: string };
  expect(complete.before.endsWith('const x =  ')).toBe(true);
  await page.keyboard.press('Tab');
  await expect(page.locator('.cm-ai-ghost')).toHaveCount(0);
  await expect(editor(page)).toContainText('const x =  subtract(a, b);');
});

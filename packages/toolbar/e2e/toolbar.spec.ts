import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const toolbarBundle = path.resolve(import.meta.dirname, '../dist/index.global.js');
const reactBundle = path.resolve(import.meta.dirname, '../../adapter-react/dist/index.global.js');
const APP = 'http://localhost:5119/';
const SHORTCUT = 'Alt+Shift+KeyA';

interface Win {
  __sent: Array<{ ids: string[]; md: string }>;
  __emit?: (u: { id: string; status: string; reply?: string }) => void;
  __tb: { annotations: Array<Record<string, any>>; isAnnotating(): boolean };
  __appClicked?: boolean;
}

/** Injects the adapter and toolbar, with a two-way stub handler and a one-way one. */
async function setup(page: Page, opts: { syncResult?: unknown[] } = {}) {
  await page.waitForSelector('[data-testid="filter-apply"]');
  await page.addScriptTag({ path: reactBundle });
  await page.addScriptTag({ path: toolbarBundle });
  await page.evaluate((syncResult) => {
    const w = window as unknown as Win & Record<string, any>;
    w.__sent = [];
    const stub = {
      name: 'stub', label: 'Send to stub', schemaVersions: [1], twoWay: true,
      available: async () => true,
      send: async (batch: Array<{ id: string }>, ctx: { toMarkdown(b: unknown[]): string }) => {
        w.__sent.push({ ids: batch.map((a) => a.id), md: ctx.toMarkdown(batch) });
        return { ok: true };
      },
      onUpdate: (cb: Win['__emit']) => { w.__emit = cb; return () => {}; },
      sync: async () => syncResult ?? [],
    };
    const copy = { name: 'copy', label: 'Copy', schemaVersions: [1], twoWay: false, send: async () => ({ ok: true, message: 'Copied' }) };
    w.__tb = w.AgenticUIToolbar.init({ adapters: [w.AgenticUIReact.react()], handlers: [stub, copy] });
  }, opts.syncResult);
}

const tb = (page: Page) => page.locator('agentic-ui-toolbar');
const annotations = (page: Page) => page.evaluate(() => (window as unknown as Win).__tb.annotations);

async function addNote(page: Page, selector: string, comment: string) {
  if (!(await page.evaluate(() => (window as unknown as Win).__tb.isAnnotating()))) await page.keyboard.press(SHORTCUT);
  await page.click(selector);
  await tb(page).locator('textarea').fill(comment);
  await tb(page).getByRole('button', { name: 'Add note' }).click();
}

test.describe('toolbar on Vite + React 19', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(APP);
    await setup(page);
  });

  test('mounts once, in a shadow root outside <body>', async ({ page }) => {
    expect(await page.evaluate(() => document.querySelectorAll('agentic-ui-toolbar').length)).toBe(1);
    expect(await page.evaluate(() => document.querySelector('agentic-ui-toolbar')!.parentElement === document.documentElement)).toBe(true);
    await page.evaluate(() => (window as any).AgenticUIToolbar.init({}));
    expect(await page.evaluate(() => document.querySelectorAll('agentic-ui-toolbar').length)).toBe(1);
  });

  test('the shortcut toggles annotate mode; hovering shows the component', async ({ page }) => {
    const annotate = tb(page).locator('[data-action="annotate"]');
    await expect(annotate).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press(SHORTCUT);
    await expect(annotate).toHaveAttribute('aria-pressed', 'true');
    await page.hover('[data-testid="filter-apply"]');
    await expect(tb(page).locator('.label')).toHaveText('Button · button');
    await page.keyboard.press('Escape');
    await expect(annotate).toHaveAttribute('aria-pressed', 'false');
  });

  test('click, comment, save: a pin appears and the app never sees the click', async ({ page }) => {
    await page.evaluate(() => document.querySelector('[data-testid="filter-apply"]')!.addEventListener('click', () => { (window as unknown as Win).__appClicked = true; }));
    await addNote(page, '[data-testid="filter-apply"]', 'Make this full width on mobile');
    await expect(tb(page).locator('.pin')).toHaveText('1');
    expect(await page.evaluate(() => (window as unknown as Win).__appClicked)).toBeUndefined();
    const [a] = await annotations(page);
    expect(a).toMatchObject({ comment: 'Make this full width on mobile', status: 'draft', target: { kind: 'element' } });
    expect(a!.target.elements[0].component).toMatchObject({ name: 'Button', callSite: { file: 'src/shared/features/orders/FilterPanel.tsx', line: 7 } });
  });

  test('notes survive a page reload', async ({ page }) => {
    await addNote(page, '[data-testid="badge"]', 'Wrong colour');
    await page.reload();
    await setup(page);
    await expect(tb(page).locator('.pin')).toHaveText('1');
    await expect(tb(page).locator('[data-action="list"] .count')).toHaveText('1');
  });

  test('Shift-click selects several elements; Enter comments on all of them', async ({ page }) => {
    await page.keyboard.press(SHORTCUT);
    await page.click('[data-testid="badge"]', { modifiers: ['Shift'] });
    await page.click('[data-testid="title"]', { modifiers: ['Shift'] });
    await expect(tb(page).locator('.selected')).toHaveCount(2);
    await page.keyboard.press('Enter');
    await expect(tb(page).locator('.popover .title')).toHaveText('2 elements');
    // Both stay marked while the comment is typed.
    await expect(tb(page).locator('.selected')).toHaveCount(2);
    await tb(page).locator('textarea').fill('Align these');
    await tb(page).getByRole('button', { name: 'Add note' }).click();
    const [a] = await annotations(page);
    expect(a!.target.elements.map((e: { component: { name: string } }) => e.component.name)).toEqual(['Badge', 'OrdersPage']);

    // One pin, on the first element (not the last one clicked), and in the same place after a reload.
    const pin = tb(page).locator('.pin');
    await expect(pin).toHaveCount(1);
    const badge = (await page.locator('[data-testid="badge"]').boundingBox())!;
    const at = async () => (await pin.boundingBox())!;
    await page.waitForTimeout(600); // past the pin's entrance animation
    const before = await at();
    expect(Math.abs(before.x + 12 - (badge.x + badge.width))).toBeLessThan(16);
    expect(Math.abs(before.y + 12 - badge.y)).toBeLessThan(16);
    // Hovering the pin outlines every element.
    await pin.hover();
    await expect(tb(page).locator('.focus')).toHaveCount(2);
    await page.mouse.move(0, 0);
    await page.reload();
    await setup(page);
    await expect(pin).toHaveCount(1);
    // Still on the badge's corner, where it was before the reload (it used to move to the title).
    await page.waitForTimeout(600); // past the pin's entrance animation
    const after = await at();
    const badgeAfter = (await page.locator('[data-testid="badge"]').boundingBox())!;
    expect(Math.abs(after.x - before.x)).toBeLessThan(2);
    expect(Math.abs(after.y - before.y)).toBeLessThan(2);
    expect(Math.abs(after.x + 12 - (badgeAfter.x + badgeAfter.width))).toBeLessThan(16);
  });

  test('dragging selects an area', async ({ page }) => {
    await page.keyboard.press(SHORTCUT);
    const box = (await page.locator('[data-testid="filters"]').boundingBox())!;
    await page.mouse.move(box.x - 4, box.y - 4);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width + 4, box.y + box.height + 4, { steps: 5 });
    await page.mouse.up();
    await expect(tb(page).locator('.popover .title')).toContainText('Area');
    await tb(page).locator('textarea').fill('Tighten spacing');
    await tb(page).getByRole('button', { name: 'Add note' }).click();
    const [a] = await annotations(page);
    expect(a!.target.kind).toBe('area');
    expect(a!.target.elements[0].selector).toBe('[data-testid="filters"]');
  });

  test('Alt-drag selects text', async ({ page }) => {
    await page.keyboard.press(SHORTCUT);
    const box = (await page.locator('[data-testid="title"]').boundingBox())!;
    await page.keyboard.down('Alt');
    await page.mouse.move(box.x + 1, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 1, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    await page.keyboard.up('Alt');
    await expect(tb(page).locator('.popover .title')).toHaveText('Text in OrdersPage');
  });

  test('selecting text, then pressing the shortcut, comments on the selection', async ({ page }) => {
    await page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector('[data-testid="title"]')!);
      window.getSelection()!.addRange(range);
    });
    await page.keyboard.press(SHORTCUT);
    await expect(tb(page).locator('.popover .title')).toHaveText('Text in OrdersPage');
    await expect(tb(page).locator('.popover .sub')).toHaveText('“Orders”');
  });

  test('password fields cannot be annotated', async ({ page }) => {
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<input type="password" data-testid="pw">'));
    await page.keyboard.press(SHORTCUT);
    await page.click('[data-testid="pw"]');
    await expect(tb(page).locator('.toast')).toContainText("can't be annotated");
    await expect(tb(page).locator('.popover')).toBeHidden();
  });

  test('sends drafts, then shows status and replies from a two-way handler', async ({ page }) => {
    await addNote(page, '[data-testid="filter-apply"]', 'Bigger');
    await page.keyboard.press('Escape');
    await tb(page).locator('[data-handler="stub"]').click();
    await expect(tb(page).locator('.pin')).toHaveClass(/s-pending/);
    const sent = await page.evaluate(() => (window as unknown as Win).__sent);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.md).toContain('Comment: Bigger');
    expect(sent[0]!.md).toContain('Call site: src/shared/features/orders/FilterPanel.tsx:7');
    await expect(tb(page).locator('[data-handler="stub"]')).toBeDisabled(); // nothing left to send

    const [a] = await annotations(page);
    await page.evaluate((id) => (window as unknown as Win).__emit!({ id, status: 'resolved', reply: 'Made it 48px tall' }), a!.id);
    await expect(tb(page).locator('.pin')).toHaveClass(/s-resolved/);
    await tb(page).locator('.pin').click();
    await expect(tb(page).locator('.popover .reply')).toHaveText('Made it 48px tall');
    await expect(tb(page).locator('.popover .status')).toHaveText('Resolved');
  });

  test('one-way handlers keep notes as drafts', async ({ page }) => {
    await addNote(page, '[data-testid="badge"]', 'x');
    await page.keyboard.press('Escape');
    await tb(page).locator('[data-handler="copy"]').click();
    await expect(tb(page).locator('.toast')).toHaveText('Copied');
    const [a] = await annotations(page);
    expect(a).toMatchObject({ status: 'draft', sentTo: ['copy'] });
  });

  test('sync catches up on statuses that changed while the tab was closed', async ({ page }) => {
    await addNote(page, '[data-testid="badge"]', 'x');
    await page.keyboard.press('Escape');
    await tb(page).locator('[data-handler="stub"]').click();
    await expect(tb(page).locator('.pin')).toHaveClass(/s-pending/);
    const [a] = await annotations(page);
    await page.reload();
    await setup(page, { syncResult: [{ id: a!.id, status: 'resolved', reply: 'Done' }] });
    await expect(tb(page).locator('.pin')).toHaveClass(/s-resolved/);
  });

  test('pins follow replaced elements and detach when they are gone', async ({ page }) => {
    await addNote(page, '[data-testid="badge"]', 'x');
    await page.keyboard.press('Escape');
    // Simulate hot reload swapping the DOM node.
    await page.evaluate(() => {
      const old = document.querySelector('[data-testid="badge"]')!;
      old.replaceWith(old.cloneNode(true));
    });
    const badge = (await page.locator('[data-testid="badge"]').boundingBox())!;
    await expect.poll(async () => {
      const pin = await tb(page).locator('.pin').boundingBox();
      return pin ? Math.abs(pin.y - (badge.y - 12)) < 3 : false;
    }).toBe(true);

    await page.evaluate(() => document.querySelector('[data-testid="badge"]')!.remove());
    await expect(tb(page).locator('.pin')).toHaveCount(0);
    await tb(page).locator('[data-action="list"]').click();
    await expect(tb(page).locator('.panel')).toContainText('Detached');
  });

  test('editing and deleting a note from its pin', async ({ page }) => {
    await addNote(page, '[data-testid="badge"]', 'first');
    await page.keyboard.press('Escape');
    await tb(page).locator('.pin').click();
    await tb(page).locator('textarea').fill('second');
    await tb(page).getByRole('button', { name: 'Save' }).click();
    expect((await annotations(page))[0]!.comment).toBe('second');
    await tb(page).locator('.pin').click();
    await tb(page).getByRole('button', { name: 'Delete' }).click();
    await expect(tb(page).locator('.pin')).toHaveCount(0);
  });

  test('settings: position, handlers and shortcut persist', async ({ page }) => {
    await tb(page).locator('[data-action="settings"]').click();
    await tb(page).getByLabel('Toolbar position').selectOption('top-left');
    await tb(page).locator('[data-handler-toggle="copy"]').uncheck();
    await tb(page).locator('[data-action="record-shortcut"]').click();
    await page.keyboard.press('Control+Alt+KeyN');
    await page.reload();
    await setup(page);
    await expect(tb(page).locator('.dock')).toHaveClass(/top-left/);
    await expect(tb(page).locator('[data-handler="copy"]')).toHaveCount(0);
    await expect(tb(page).locator('[data-handler="stub"]')).toHaveCount(1);
    await page.keyboard.press('Control+Alt+KeyN');
    await expect(tb(page).locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'true');
  });
});

test('Next.js: survives hydration and names Server Components on hover', async ({ page }) => {
  await page.goto('http://localhost:5120/orders');
  await setup(page);
  await page.keyboard.press(SHORTCUT);
  await page.hover('[data-testid="server-title"]');
  await expect(tb(page).locator('.label')).toHaveText('OrdersHeader · h1');
  await page.hover('[data-testid="filter-apply"]');
  await expect(tb(page).locator('.label')).toHaveText('Button · button');
});

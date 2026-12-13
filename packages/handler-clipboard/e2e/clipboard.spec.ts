import path from 'node:path';
import { expect, test } from '@playwright/test';

const bundles = [
  '../../adapter-react/dist/index.global.js',
  '../../toolbar/dist/index.global.js',
  '../dist/index.global.js',
].map((p) => path.resolve(import.meta.dirname, p));

test('Copy puts agent-ready markdown on the system clipboard', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('http://localhost:5119/');
  await page.waitForSelector('[data-testid="filter-apply"]');
  for (const p of bundles) await page.addScriptTag({ path: p });
  await page.evaluate(() => {
    const w = window as any;
    w.AgenticUIToolbar.init({ adapters: [w.AgenticUIReact.react()], handlers: [w.AgenticUIClipboard.clipboard()] });
  });
  const tb = page.locator('agentic-ui-toolbar');

  await page.keyboard.press('Alt+Shift+KeyA');
  await page.click('[data-testid="filter-apply"]');
  await tb.locator('textarea').fill('Make this button full width on mobile');
  await tb.getByRole('button', { name: 'Add note' }).click();
  await page.keyboard.press('Escape');
  await tb.locator('[data-handler="clipboard"]').click();
  await expect(tb.locator('.toast')).toHaveText('Copied 1 note. Paste them into your agent.');

  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain('Fix these UI issues');
  expect(text).toContain('### 1. Button: "Apply filters" button');
  expect(text).toContain('Comment: Make this button full width on mobile');
  expect(text).toContain('Element: [data-testid="filter-apply"]');
  expect(text).toContain('Call site: src/shared/features/orders/FilterPanel.tsx:7');
  expect(text).toContain('Component source: src/shared/ui/Button.tsx:4');
});

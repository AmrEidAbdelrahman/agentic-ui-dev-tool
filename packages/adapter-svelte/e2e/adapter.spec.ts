import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const bundle = path.resolve(import.meta.dirname, '../dist/index.global.js');

async function resolveIn(page: Page, selector: string) {
  return page.evaluate((sel) => {
    const w = window as unknown as { AgenticUISvelte: typeof import('../src/index.js') };
    const adapter = w.AgenticUISvelte.svelte();
    if (!adapter.detect()) throw new Error('Svelte not detected');
    return adapter.resolve(document.querySelector(sel)!);
  }, selector);
}

test.beforeEach(async ({ page }) => {
  await page.goto('http://localhost:5142');
  await page.waitForSelector('[data-testid="badge"]');
  await page.addScriptTag({ path: bundle });
});

test('element in a child component: source is its line, call site is the tag', async ({ page }) => {
  expect(await resolveIn(page, '[data-testid="filter-apply"]')).toEqual({
    framework: 'svelte',
    name: 'Button',
    hierarchy: ['App', 'FilterPanel', 'Button'],
    environment: 'client',
    source: { file: 'src/ui/Button.svelte', line: 5, column: 1 },
    callSite: { file: 'src/FilterPanel.svelte', line: 9, column: 3 },
  });
});

test('snippet content passed to a component, inside an {#if} block', async ({ page }) => {
  expect(await resolveIn(page, '[data-testid="badge"]')).toEqual({
    framework: 'svelte',
    name: 'Card',
    hierarchy: ['App', 'FilterPanel', 'Card'],
    environment: 'client',
    source: { file: 'src/FilterPanel.svelte', line: 12, column: 7 },
    callSite: { file: 'src/FilterPanel.svelte', line: 11, column: 5 },
  });
});

test('element in the root component', async ({ page }) => {
  expect(await resolveIn(page, 'main')).toMatchObject({ name: 'App', hierarchy: ['App'], source: { file: 'src/App.svelte', line: 5 } });
});

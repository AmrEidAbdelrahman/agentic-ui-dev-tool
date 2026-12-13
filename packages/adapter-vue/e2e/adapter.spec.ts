import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const bundle = path.resolve(import.meta.dirname, '../dist/index.global.js');

async function resolveIn(page: Page, selector: string) {
  return page.evaluate((sel) => {
    const w = window as unknown as { AgenticUIVue: typeof import('../src/index.js') };
    const adapter = w.AgenticUIVue.vue();
    if (!adapter.detect()) throw new Error('Vue not detected');
    return adapter.resolve(document.querySelector(sel)!);
  }, selector);
}

test.beforeEach(async ({ page }) => {
  await page.goto('http://localhost:5141');
  await page.waitForSelector('[data-testid="badge"]');
  await page.addScriptTag({ path: bundle });
});

test('script setup component without a name is named after its file', async ({ page }) => {
  expect(await resolveIn(page, '[data-testid="filter-apply"]')).toEqual({
    framework: 'vue',
    name: 'BaseButton',
    hierarchy: ['App', 'FilterPanel', 'BaseButton'],
    environment: 'client',
    source: { file: 'src/ui/BaseButton.vue' },
    callSite: { file: 'src/FilterPanel.vue' },
  });
});

test('slot content sits in the component that renders the slot; options name wins', async ({ page }) => {
  expect(await resolveIn(page, '[data-testid="badge"]')).toMatchObject({
    name: 'OrderCard',
    hierarchy: ['App', 'FilterPanel', 'OrderCard'],
    source: { file: 'src/ui/Card.vue' },
    callSite: { file: 'src/FilterPanel.vue' },
  });
});

test("an element in a component's own template", async ({ page }) => {
  expect(await resolveIn(page, 'h2')).toMatchObject({ name: 'FilterPanel', hierarchy: ['App', 'FilterPanel'], source: { file: 'src/FilterPanel.vue' }, callSite: { file: 'src/App.vue' } });
});

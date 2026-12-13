import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const bundle = path.resolve(import.meta.dirname, '../dist/index.global.js');

async function resolveIn(page: Page, selector: string) {
  return page.evaluate((sel) => {
    const w = window as unknown as { AgenticUIAngular: typeof import('../src/index.js') };
    const adapter = w.AgenticUIAngular.angular();
    if (!adapter.detect()) throw new Error('Angular not detected');
    return adapter.resolve(document.querySelector(sel)!);
  }, selector);
}

test.beforeEach(async ({ page }) => {
  await page.goto('http://localhost:5143');
  await page.waitForSelector('[data-testid="badge"]');
  await page.addScriptTag({ path: bundle });
});

test('element in a component template: names from the debug API', async ({ page }) => {
  expect(await resolveIn(page, '[data-testid="filter-apply"]')).toEqual({
    framework: 'angular',
    name: 'ButtonComponent',
    hierarchy: ['AppComponent', 'FilterPanelComponent', 'ButtonComponent'],
    environment: 'client',
  });
});

test('projected content lists the component it is projected into, with AOT debug info', async ({ page }) => {
  expect(await resolveIn(page, '[data-testid="badge"]')).toEqual({
    framework: 'angular',
    name: 'CardComponent',
    hierarchy: ['AppComponent', 'FilterPanelComponent', 'CardComponent'],
    environment: 'client',
    source: { file: 'src/main.ts', line: 9 },
  });
});

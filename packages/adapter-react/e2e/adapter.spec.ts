import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { parseSourceMap, type SourceMap } from '../src/sourcemap.js';
import { serverFrameFile, type Location, type StackFrame } from '../src/index.js';

const bundle = path.resolve(import.meta.dirname, '../dist/index.global.js');

// Stand-in for the bridge's resolve-frames endpoint: maps Server Component
// frames through the source maps next to Next's compiled server chunks.
const serverMaps = new Map<string, Promise<SourceMap | null>>();
async function resolveServerFrames(frames: StackFrame[]): Promise<Array<Location | null>> {
  return Promise.all(frames.map(async (f) => {
    const file = fileURLToPath(decodeURIComponent(serverFrameFile(f.url)));
    let map = serverMaps.get(file);
    if (!map) {
      map = readFile(`${file}.map`, 'utf8').then((raw) => parseSourceMap(JSON.parse(raw), pathToFileURL(`${file}.map`).href), () => null);
      serverMaps.set(file, map);
    }
    const pos = (await map)?.originalPositionFor(f.line, f.column);
    return pos ? { file: pos.source, line: pos.line, column: pos.column } : null;
  }));
}

async function resolveIn(page: Page, selector: string, options: Record<string, unknown> = {}) {
  return page.evaluate(async ([sel, opts]) => {
    const w = window as unknown as {
      AgenticUIReact: typeof import('../src/index.js');
      __resolveServerFrames?: (f: unknown) => Promise<unknown>;
    };
    const adapter = w.AgenticUIReact.react({
      ...opts,
      ...(w.__resolveServerFrames ? { resolveServerFrames: (f) => w.__resolveServerFrames!(f) as never } : {}),
    });
    if (!adapter.detect()) throw new Error('React not detected');
    const started = performance.now();
    const result = await adapter.resolve(document.querySelector(sel)!);
    return { result, ms: performance.now() - started };
  }, [selector, options] as const);
}

interface Expected { name: string; hierarchy: string[]; source: [string, number]; callSite?: [string, number]; environment?: string }

const CLIENT: Record<string, Expected> = {
  '[data-testid="filter-apply"]': { name: 'Button', hierarchy: ['FilterPanel', 'Button'], source: ['src/shared/ui/Button.tsx', 4], callSite: ['src/shared/features/orders/FilterPanel.tsx', 7] },
  '[data-testid="badge"]': { name: 'Badge', hierarchy: ['FilterPanel', 'Card', 'Badge'], source: ['src/shared/ui/Badge.tsx', 3], callSite: ['src/shared/features/orders/FilterPanel.tsx', 9] },
  '[data-testid="card"]': { name: 'Card', hierarchy: ['FilterPanel', 'Card'], source: ['src/shared/ui/Badge.tsx', 6], callSite: ['src/shared/features/orders/FilterPanel.tsx', 8] },
};

function check(result: Record<string, unknown> | null, want: Expected) {
  expect(result).not.toBeNull();
  const r = result as { name: string; hierarchy: string[]; environment: string; source?: { file: string; line: number }; callSite?: { file: string; line: number } };
  expect(r.name).toBe(want.name);
  expect(r.environment).toBe(want.environment ?? 'client');
  // The hierarchy must end with the expected components, in order, with no framework internals between them.
  expect(r.hierarchy.slice(-want.hierarchy.length)).toEqual(want.hierarchy);
  expect(r.source?.file.endsWith(want.source[0])).toBe(true);
  expect(r.source?.line).toBe(want.source[1]);
  if (want.callSite) {
    expect(r.callSite?.file.endsWith(want.callSite[0])).toBe(true);
    expect(r.callSite?.line).toBe(want.callSite[1]);
  }
}

const APPS = [
  { name: 'vite-react18', url: 'http://localhost:5118/' },
  { name: 'vite-react19', url: 'http://localhost:5119/' },
  { name: 'next-app', url: 'http://localhost:5120/orders' },
];

for (const app of APPS) {
  test.describe(app.name, () => {
    test.beforeEach(async ({ page }) => {
      await page.exposeFunction('__resolveServerFrames', resolveServerFrames);
      await page.goto(app.url);
      await page.waitForSelector('[data-testid="filter-apply"]');
      await page.addScriptTag({ path: bundle });
    });

    for (const [selector, want] of Object.entries(CLIENT)) {
      test(`resolves ${want.name}`, async ({ page }) => {
        const { result } = await resolveIn(page, selector);
        check(result, want);
      });
    }

    test('attributes non-React DOM to the nearest React ancestor, or returns null outside React', async ({ page }) => {
      await page.evaluate(() => {
        const div = document.createElement('div');
        div.id = 'outside';
        document.body.appendChild(div);
      });
      const { result } = await resolveIn(page, '#outside');
      // In Next.js React renders <body> itself (RootLayout); in Vite apps <body> is outside React.
      if (app.name === 'next-app') expect((result as { name: string }).name).toBe('RootLayout');
      else expect(result).toBeNull();
    });
  });
}

test.describe('vite-react18 and vite-react19', () => {
  for (const url of ['http://localhost:5118/', 'http://localhost:5119/']) {
    test(`root component call site on ${url}`, async ({ page }) => {
      await page.goto(url);
      await page.addScriptTag({ path: bundle });
      const { result } = await resolveIn(page, '[data-testid="title"]');
      check(result, { name: 'OrdersPage', hierarchy: ['App', 'OrdersPage'], source: ['src/shared/features/orders/OrdersPage.tsx', 5], callSite: ['src/main.tsx', 4] });
    });
  }
});

test.describe('next-app server components', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('http://localhost:5120/orders');
    await page.waitForSelector('[data-testid="server-title"]');
    await page.addScriptTag({ path: bundle });
  });

  test('resolves a Server Component through the bridge resolver', async ({ page }) => {
    await page.exposeFunction('__resolveServerFrames', resolveServerFrames);
    const { result } = await resolveIn(page, '[data-testid="server-title"]');
    check(result, { name: 'OrdersHeader', environment: 'server', hierarchy: ['RootLayout', 'OrdersRoute', 'OrdersHeader'], source: ['app/orders/page.tsx', 3], callSite: ['app/orders/page.tsx', 8] });
  });

  test('client components keep Server Component ancestors and drop framework internals', async ({ page }) => {
    await page.exposeFunction('__resolveServerFrames', resolveServerFrames);
    const { result } = await resolveIn(page, '[data-testid="filter-apply"]');
    expect((result as { hierarchy: string[] }).hierarchy).toEqual(['RootLayout', 'OrdersRoute', 'ClientFilterPanel', 'FilterPanel', 'Button']);
  });

  test('without the bridge, Server Components have names but no locations', async ({ page }) => {
    const { result } = await resolveIn(page, '[data-testid="server-title"]');
    const r = result as { name: string; source?: unknown; callSite?: unknown };
    expect(r.name).toBe('OrdersHeader');
    expect(r.source).toBeUndefined();
    expect(r.callSite).toBeUndefined();
  });

  test('a short source timeout still returns the hierarchy', async ({ page }) => {
    const { result, ms } = await resolveIn(page, '[data-testid="filter-apply"]', { sourceTimeoutMs: 1 });
    expect((result as { name: string }).name).toBe('Button');
    expect(ms).toBeLessThan(400);
  });
});

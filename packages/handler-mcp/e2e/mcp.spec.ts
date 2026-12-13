import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer, DaemonClient, startDaemon, type Daemon } from '@agentic-ui/bridge';

const TOKEN = 'e2e-token-0123456789abcdef0123';
const bundles = [
  '../../adapter-react/dist/index.global.js',
  '../../toolbar/dist/index.global.js',
  '../dist/index.global.js',
].map((p) => path.resolve(import.meta.dirname, p));

/** An MCP client connected the way Claude Code would be, through the bridge's MCP server. */
async function claude(d: Daemon, root: string) {
  const server = createMcpServer(new DaemonClient(root, { port: d.port, token: TOKEN }, () => {}));
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'claude-code-stand-in', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  return async (name: string, args: Record<string, unknown> = {}) =>
    ((await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }> }).content[0]!.text;
}

async function setup(page: Page, port: number) {
  await page.waitForSelector('[data-testid="filter-apply"]');
  for (const p of bundles) await page.addScriptTag({ path: p });
  await page.evaluate(({ port, token }) => {
    const w = window as any;
    const bridge = w.AgenticUIMcp.mcp({ port, token });
    w.__tb = w.AgenticUIToolbar.init({
      adapters: [w.AgenticUIReact.react({ resolveServerFrames: bridge.resolveServerFrames })],
      handlers: [bridge],
    });
  }, { port, token: TOKEN });
}

async function addNote(page: Page, selector: string, comment: string) {
  const tb = page.locator('agentic-ui-toolbar');
  await page.keyboard.press('Alt+Shift+KeyA');
  await page.click(selector);
  await tb.locator('textarea').fill(comment);
  await tb.getByRole('button', { name: 'Add note' }).click();
  await page.keyboard.press('Escape');
}

test.describe('Vite + React 19 with a real bridge', () => {
  let root: string;
  let daemon: Daemon;
  test.beforeEach(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'agentic-ui-e2e-'));
    daemon = await startDaemon({ root, port: 0, token: TOKEN });
  });
  test.afterEach(async () => {
    await daemon.close();
    rmSync(root, { recursive: true, force: true });
  });

  test('send, Claude resolves over MCP, and the pin updates live', async ({ page }) => {
    await page.goto('http://localhost:5119/');
    await setup(page, daemon.port);
    const tb = page.locator('agentic-ui-toolbar');
    await addNote(page, '[data-testid="filter-apply"]', 'Make this full width on mobile');

    await tb.locator('[data-handler="mcp"]').click();
    await expect(tb.locator('.toast')).toContainText('Sent 1 note to Claude Code');
    await expect(tb.locator('.pin')).toHaveClass(/s-pending/);

    const call = await claude(daemon, root);
    const list = await call('list_pending');
    expect(list).toContain('Comment: Make this full width on mobile');
    expect(list).toContain('Call site: src/shared/features/orders/FilterPanel.tsx:7');
    const id = list.match(/ID: (\S+)/)![1]!;

    await call('acknowledge', { id, reply: 'Looking at FilterPanel' });
    await expect(tb.locator('.pin')).toHaveClass(/s-acknowledged/);
    await call('resolve', { id, summary: 'Button is now w-full below 640px' });
    await expect(tb.locator('.pin')).toHaveClass(/s-resolved/);
    await tb.locator('.pin').click();
    await expect(tb.locator('.popover .reply')).toHaveText('Button is now w-full below 640px');
  });

  test('changes made while the page was closed appear after reload', async ({ page }) => {
    await page.goto('http://localhost:5119/');
    await setup(page, daemon.port);
    const tb = page.locator('agentic-ui-toolbar');
    await addNote(page, '[data-testid="badge"]', 'Wrong colour');
    await tb.locator('[data-handler="mcp"]').click();
    await expect(tb.locator('.pin')).toHaveClass(/s-pending/);
    await page.goto('about:blank');

    const call = await claude(daemon, root);
    const id = (await call('list_pending')).match(/ID: (\S+)/)![1]!;
    await call('dismiss', { id, reason: 'Matches the design system' });

    await page.goto('http://localhost:5119/');
    await setup(page, daemon.port);
    await expect(tb.locator('.pin')).toHaveClass(/s-dismissed/);
  });

  test('the Send button is disabled while the bridge is not running', async ({ page }) => {
    await page.goto('http://localhost:5119/');
    await setup(page, 1); // nothing listens on port 1
    const tb = page.locator('agentic-ui-toolbar');
    await addNote(page, '[data-testid="badge"]', 'x');
    await expect(tb.locator('[data-handler="mcp"]')).toBeDisabled();
    await expect(tb.locator('[data-handler="mcp"]')).toHaveAttribute('title', 'Send to Claude Code is not available');
  });
});

test('Next.js: Server Component locations come from the bridge', async ({ page }) => {
  const root = path.resolve(import.meta.dirname, '../../../fixtures/next-app');
  const daemon = await startDaemon({ root, port: 0, token: TOKEN });
  try {
    await page.goto('http://localhost:5120/orders');
    await setup(page, daemon.port);
    const tb = page.locator('agentic-ui-toolbar');
    await addNote(page, '[data-testid="server-title"]', 'Use the page title style');
    await tb.locator('[data-handler="mcp"]').click();
    await expect(tb.locator('.pin')).toHaveClass(/s-pending/);

    const [stored] = daemon.store.list(['pending']).filter((a) => a.comment === 'Use the page title style');
    const component = stored!.target.kind === 'element' ? stored!.target.elements[0]!.component : undefined;
    expect(component).toMatchObject({
      name: 'OrdersHeader',
      environment: 'server',
      hierarchy: ['RootLayout', 'OrdersRoute', 'OrdersHeader'],
      source: { file: 'app/orders/page.tsx', line: 3 },
      callSite: { file: 'app/orders/page.tsx', line: 8 },
    });
  } finally {
    await daemon.close();
    rmSync(path.join(root, '.agentic-ui'), { recursive: true, force: true });
  }
});

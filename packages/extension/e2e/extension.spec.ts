import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, expect, test, type BrowserContext, type Page, type Worker } from '@playwright/test';
import { BridgeSession, DaemonClient, startDaemon, type Daemon, type PairedClient } from '@agentic-ui/bridge';

const EXT = path.resolve(import.meta.dirname, '../dist-test');
const APP = 'http://localhost:5121';

/** Extensions need full Chromium (not the headless shell): PW_CHROMIUM, else any cached build, else Playwright's own. */
function chromiumPath(): string | undefined {
  if (process.env.PW_CHROMIUM) return process.env.PW_CHROMIUM;
  const cache = path.join(homedir(), '.cache/ms-playwright');
  if (!existsSync(cache)) return undefined;
  for (const dir of readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse()) {
    const exe = path.join(cache, dir, 'chrome-linux64/chrome');
    if (existsSync(exe)) return exe;
  }
  return undefined;
}
const executablePath = chromiumPath();

interface Env { context: BrowserContext; sw: Worker; id: string; page: Page }

async function launch(app = APP, pathname = '/', args: string[] = []): Promise<Env> {
  const context = await chromium.launchPersistentContext(mkdtempSync(path.join(tmpdir(), 'agentic-ui-ext-')), {
    channel: 'chromium',
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, ...args],
  });
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const id = new URL(sw.url()).host;
  const page = await context.newPage();
  await page.goto(`${app}${pathname}`);
  await page.waitForSelector('[data-testid="filter-apply"]');
  return { context, sw, id, page };
}

/** What a click on the extension icon does. */
async function activate(env: Env, app = APP): Promise<void> {
  await env.page.bringToFront();
  await env.sw.evaluate(async (a) => {
    const [tab] = await chrome.tabs.query({ url: `${a}/*` });
    await (self as unknown as { __agenticUI: { activate(t: chrome.tabs.Tab): Promise<void> } }).__agenticUI.activate(tab!);
  }, app);
}

const toolbar = (p: Page) => p.locator('agentic-ui-toolbar');

async function addNote(p: Page, selector: string, comment: string): Promise<void> {
  const tb = toolbar(p);
  await expect(tb.locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'true');
  await p.click(selector);
  await tb.locator('textarea').fill(comment);
  await tb.getByRole('button', { name: 'Add note' }).click();
}

async function stored(env: Env, app = APP): Promise<Array<Record<string, any>>> {
  return env.sw.evaluate(async (key) => ((await chrome.storage.local.get(key))[key] as Array<Record<string, any>>) ?? [], `agentic-ui:${app}:annotations`);
}

async function setSite(env: Env, settings: Record<string, unknown>): Promise<void> {
  await env.sw.evaluate(async ([app, s]) => { await chrome.storage.sync.set({ [`site:${app}`]: s }); }, [APP, settings] as const);
}

test.describe('extension on a localhost React dev build', () => {
  let env: Env;
  let daemon: Daemon | undefined;
  test.afterEach(async () => { await env?.context.close(); await daemon?.close(); daemon = undefined; });

  test('captures component, source and a masked screenshot, pairs with the bridge, and shows resolved status', async () => {
    env = await launch();
    const root = mkdtempSync(path.join(tmpdir(), 'agentic-ui-proj-'));
    const paired: PairedClient[] = [];
    daemon = await startDaemon({ root, port: 0, token: 'main-token-0123456789abcdef', paired, savePaired: (p) => paired.splice(0, paired.length, ...p) });
    const d = daemon;

    // Pair through the options page, as a developer would.
    const start = await (await fetch(`${d.url}/pair/start`, { method: 'POST', headers: { 'x-agentic-ui-token': 'main-token-0123456789abcdef' } })).json() as { code: string };
    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html?site=${encodeURIComponent(APP)}#sites`);
    const card = options.locator(`[data-origin="${APP}"]`);
    await options.getByRole('tab', { name: 'Coding agent' }).click();
    await card.getByLabel('Pairing code').fill(start.code);
    await card.getByRole('button', { name: 'Pair' }).click();
    await expect(card.getByText(/Paired with agentic-ui-proj-/)).toBeVisible();
    await options.close();

    await activate(env);
    await expect(toolbar(env.page)).toHaveCount(1);
    await expect(toolbar(env.page).locator('[data-handler="mcp"]')).toBeVisible();
    await addNote(env.page, '[data-testid="filter-apply"]', 'Make this button full width on mobile');

    await expect.poll(async () => (await stored(env)).length).toBe(1);
    const [a] = await stored(env);
    const el = a!.target.elements[0];
    expect(el.component.name).toBe('Button');
    expect(el.component.hierarchy).toEqual(expect.arrayContaining(['FilterPanel', 'Button']));
    expect(el.component.source.file).toMatch(/Button\.tsx$/);
    expect(el.component.callSite.file).toMatch(/FilterPanel\.tsx$/);
    expect(a!.screenshot.dataUrl).toMatch(/^data:image\/webp;base64,/);
    expect(a!.screenshot.rect.width).toBeGreaterThan(0);
    // The probe attribute used to reach the main world is gone.
    expect(await env.page.evaluate(() => [...document.querySelectorAll('*')].some((n) => [...n.attributes].some((at) => at.name.startsWith('data-agentic-ui-probe'))))).toBe(false);

    // Send to Claude Code through the paired bridge.
    const sendBtn = toolbar(env.page).locator('[data-handler="mcp"]');
    await expect(sendBtn).toBeEnabled();
    await sendBtn.click();
    await expect.poll(() => d.store.list().length).toBe(1);
    const atBridge = d.store.get(a!.id)!;
    expect(atBridge.screenshot).toBeUndefined();
    const shot = (atBridge.extensions?.bridge as { screenshot: { file: string } }).screenshot.file;
    expect(existsSync(path.join(root, shot))).toBe(true);
    await expect.poll(async () => (await stored(env))[0]?.status).toBe('pending');

    // Claude resolves it: the pin turns resolved over the content script's status stream.
    await fetch(`${d.url}/annotations/${a!.id}/status`, {
      method: 'POST', headers: { 'x-agentic-ui-token': 'main-token-0123456789abcdef', 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'resolved', reply: 'Button is full width below 640px' }),
    });
    await expect(toolbar(env.page).locator('.pin')).toHaveClass(/s-resolved/, { timeout: 15_000 });
    expect((await stored(env))[0]?.reply).toBe('Button is full width below 640px');
  });

  test('raises a Chrome notification for the agent\'s question while the note\'s page is not in front, and clears it once answered', async () => {
    env = await launch();
    await activate(env);
    await addNote(env.page, '[data-testid="filter-apply"]', 'Make it blue');
    await expect.poll(async () => (await stored(env)).length).toBe(1);
    const other = await env.context.newPage();
    await other.goto('about:blank');
    await other.bringToFront();
    const notes = await stored(env);
    const setNotes = (list: unknown) => env.sw.evaluate(async ([key, l]) => { await chrome.storage.local.set({ [key]: l }); }, [`agentic-ui:${APP}:annotations`, list] as const);
    const shown = () => env.sw.evaluate(() => chrome.notifications.getAll().then(Object.keys));
    const id = `ask|${encodeURIComponent(APP)}|${encodeURIComponent(notes[0]!.id)}|p1`;

    await setNotes([{ ...notes[0], status: 'acknowledged', ask: { id: 'p1', kind: 'permission', text: 'Claude wants to use Bash: Run tests' } }]);
    await expect.poll(shown).toEqual([id]);
    // Answered on the pin or in the terminal: the notification goes.
    await setNotes([{ ...notes[0], status: 'acknowledged' }]);
    await expect.poll(shown).toEqual([]);
  });

  test('the side panel\'s agent tab shows the session live, answers permissions and messages Claude', async () => {
    env = await launch();
    const root = mkdtempSync(path.join(tmpdir(), 'agentic-ui-proj-'));
    const paired: PairedClient[] = [];
    const TOKEN = 'main-token-0123456789abcdef';
    daemon = await startDaemon({ root, port: 0, token: TOKEN, paired, savePaired: (p) => paired.splice(0, paired.length, ...p) });
    const d = daemon;
    const bridge = async (method: string, p: string, body?: unknown) => (await fetch(`${d.url}${p}`, {
      method, headers: { 'x-agentic-ui-token': TOKEN, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
    })).json() as Promise<any>;
    const { code } = await bridge('POST', '/pair/start');
    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html?site=${encodeURIComponent(APP)}#sites`);
    const card = options.locator(`[data-origin="${APP}"]`);
    await options.getByRole('tab', { name: 'Coding agent' }).click();
    await card.getByLabel('Pairing code').fill(code);
    await card.getByRole('button', { name: 'Pair' }).click();
    await expect(card.getByText(/Paired with agentic-ui-proj-/)).toBeVisible();
    await options.close();

    const panel = await env.context.newPage();
    await panel.setViewportSize({ width: 380, height: 800 });
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    // No agent has connected yet: it isn't known which one this project uses.
    await panel.getByRole('tab', { name: 'Coding agent' }).click();
    await expect(panel.getByText('No coding agent connected')).toBeVisible();
    await expect(panel.locator('.cc-hint')).toContainText('setup <codex|grok|gemini|cursor|copilot>');

    // Written with no session running: it waits for the next one.
    await panel.getByLabel('Message to the agent').fill('Start with the header');
    await panel.getByLabel('Message to the agent').press('Enter');
    const waiting = panel.locator('.cc-item.developer').filter({ hasText: 'Start with the header' });
    await expect(waiting.locator('.cc-wait')).toContainText('Waiting for an agent session');

    // A session's MCP server connects and collects it; then Claude Code asks to run a command.
    // Bridges before API 6 don't name the agent: only Claude Code connected to those.
    await bridge('POST', '/sessions/s1', { client: 'claude-code 2.1.0' });
    await expect(panel.getByText('Connected · claude-code 2.1.0', { exact: false })).toBeVisible();
    await expect(panel.getByRole('tab', { name: 'Claude Code' })).toBeVisible();
    await expect(waiting.locator('.cc-wait')).toContainText('Waiting for Claude Code to pick it up');
    const got = await bridge('GET', '/watch?session=s1&after=0&timeout=1');
    expect(got.inbox).toEqual([expect.objectContaining({ type: 'message', text: 'Start with the header' })]);
    // Delivered once the session's next poll confirms it got that answer.
    await expect(waiting.locator('.cc-wait')).toHaveCount(1);
    await bridge('GET', `/watch?session=s1&after=${got.cursor}&timeout=1`);
    await expect(waiting.locator('.cc-wait')).toHaveCount(0);
    await bridge('POST', '/permissions', { session: 's1', request_id: 'abcde', tool_name: 'Bash', description: 'Run the tests', input_preview: '{"command":"pnpm test"}' });
    const permission = panel.locator('[data-kind="permission"]');
    await expect(permission).toContainText('Claude wants to use Bash: Run the tests');
    await expect(permission.locator('pre')).toHaveText('{"command":"pnpm test"}');
    await permission.getByRole('button', { name: 'Allow' }).click();
    await expect(permission).toContainText('Allowed');

    // The developer writes to Claude; Claude replies.
    await panel.getByLabel('Message to Claude Code').fill('Also check dark mode');
    await panel.getByLabel('Message to Claude Code').press('Enter');
    await expect(panel.locator('.cc-item.developer .cc-bubble').last()).toHaveText('Also check dark mode');
    const inbox = (await bridge('GET', '/watch?session=s1&after=0&timeout=1')).inbox;
    expect(inbox).toEqual([{ type: 'verdict', request_id: 'abcde', behavior: 'allow' }, expect.objectContaining({ type: 'message', text: 'Also check dark mode' })]);
    await bridge('POST', '/sessions/s1/messages', { text: 'Dark mode looks right too' });
    await expect(panel.locator('.cc-item.claude .cc-bubble')).toHaveText('Dark mode looks right too');
    await panel.screenshot({ path: 'test-results/claude-tab.png', fullPage: true });

    // The session ends.
    await bridge('POST', '/sessions/s1/close');
    await expect(panel.getByText('No Claude Code session connected')).toBeVisible();

    // Codex connects instead: the tab and the session are named after it.
    await bridge('POST', '/sessions/s2', { client: 'codex-mcp-client 0.9.0', agent: 'Codex' });
    await expect(panel.getByRole('tab', { name: 'Codex' })).toBeVisible();
    await expect(panel.getByText('Connected · Codex (codex-mcp-client 0.9.0)', { exact: false })).toBeVisible();
    await expect(panel.getByLabel('Message to Codex')).toBeVisible();
  });

  test('a sent note takes follow-ups from its pin and the side panel, and shows the conversation', async () => {
    env = await launch();
    const root = mkdtempSync(path.join(tmpdir(), 'agentic-ui-proj-'));
    const paired: PairedClient[] = [];
    const TOKEN = 'main-token-0123456789abcdef';
    daemon = await startDaemon({ root, port: 0, token: TOKEN, paired, savePaired: (p) => paired.splice(0, paired.length, ...p) });
    const d = daemon;
    const bridge = async (method: string, p: string, body?: unknown) => (await fetch(`${d.url}${p}`, {
      method, headers: { 'x-agentic-ui-token': TOKEN, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
    })).json() as Promise<any>;
    const { code } = await bridge('POST', '/pair/start');
    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html?site=${encodeURIComponent(APP)}#sites`);
    const card = options.locator(`[data-origin="${APP}"]`);
    await options.getByRole('tab', { name: 'Coding agent' }).click();
    await card.getByLabel('Pairing code').fill(code);
    await card.getByRole('button', { name: 'Pair' }).click();
    await expect(card.getByText(/Paired with agentic-ui-proj-/)).toBeVisible();
    await options.close();

    await activate(env);
    const tb = toolbar(env.page);
    await addNote(env.page, '[data-testid="filter-apply"]', 'Round the corners');
    await tb.locator('[data-handler="mcp"]').click();
    await expect.poll(() => d.store.list().length).toBe(1);
    const id = d.store.list()[0]!.id;
    await bridge('POST', `/annotations/${id}/status`, { status: 'resolved', reply: 'Rounded to 8px', session: 's1' });
    await expect(tb.locator('.pin')).toHaveClass(/s-resolved/, { timeout: 15_000 });

    // On the pin: the conversation so far, and a box for as many follow-ups as needed.
    await tb.locator('.pin').click();
    await expect(tb.locator('.thread .msg.agent')).toHaveText(/Rounded to 8px/);
    const box = tb.getByLabel('Follow-up');
    await box.fill('Make it 12px');
    await box.press('Enter');
    await expect(tb.locator('.thread .msg.developer')).toHaveText(/Make it 12px/);
    await expect(tb.locator('.pin')).toHaveClass(/s-pending/);
    expect(d.store.get(id)!.status).toBe('pending');
    await box.fill('And on hover');
    await tb.locator('[data-action="follow-up"]').click();
    await expect(tb.locator('.thread .msg')).toHaveCount(3);

    // Claude answers: it lands in the same conversation.
    await bridge('POST', `/annotations/${id}/status`, { status: 'resolved', reply: '12px, hover too', session: 's1' });
    await expect(tb.locator('.thread .msg')).toHaveCount(4);
    await expect(tb.locator('.thread .msg').last()).toHaveText(/12px, hover too/);
    await env.page.screenshot({ path: 'test-results/followups-pin.png' });

    // The side panel has the same conversation and its own follow-up box.
    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    await panel.getByRole('tab', { name: 'Notes' }).click();
    await expect(panel.locator('.thread .msg')).toHaveCount(4);
    await panel.getByLabel('Follow-up').fill('One more: the shadow');
    await panel.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(panel.locator('.thread .msg')).toHaveCount(5);
    expect(d.store.get(id)!.thread!.map((m) => m.text)).toEqual(['Rounded to 8px', 'Make it 12px', 'And on hover', '12px, hover too', 'One more: the shadow']);
    await expect(tb.locator('.thread .msg')).toHaveCount(5);
  });

  test('"Send to Codex now" sends a new note to the paired bridge on save, named after the agent connected', async () => {
    env = await launch();
    const root = mkdtempSync(path.join(tmpdir(), 'agentic-ui-proj-'));
    const paired: PairedClient[] = [];
    daemon = await startDaemon({ root, port: 0, token: 'main-token-0123456789abcdef', paired, savePaired: (p) => paired.splice(0, paired.length, ...p) });
    const d = daemon;
    const start = await (await fetch(`${d.url}/pair/start`, { method: 'POST', headers: { 'x-agentic-ui-token': 'main-token-0123456789abcdef' } })).json() as { code: string };
    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html?site=${encodeURIComponent(APP)}#sites`);
    const card = options.locator(`[data-origin="${APP}"]`);
    await options.getByRole('tab', { name: 'Coding agent' }).click();
    await card.getByLabel('Pairing code').fill(start.code);
    await card.getByRole('button', { name: 'Pair' }).click();
    await expect(card.getByText(/Paired with agentic-ui-proj-/)).toBeVisible();
    await options.close();
    // Codex is connected to the project's bridge (through its MCP server).
    await fetch(`${d.url}/sessions/codex-1`, { method: 'POST', headers: { 'x-agentic-ui-token': 'main-token-0123456789abcdef', 'content-type': 'application/json' }, body: JSON.stringify({ agent: 'Codex', client: 'codex-mcp-client 0.9.0' }) });

    await activate(env);
    const tb = toolbar(env.page);
    await expect(tb.locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'true');
    await env.page.click('[data-testid="filter-apply"]');
    await tb.locator('textarea').fill('Make this button full width on mobile');
    await expect(tb.getByText('Send to Codex now')).toBeVisible();
    const sendNow = tb.locator('[data-field="mcp-send-now"]');
    await expect(sendNow).not.toBeChecked();
    await sendNow.check();
    await tb.getByRole('button', { name: 'Add note' }).click();

    // At the bridge without clicking Send.
    await expect.poll(() => d.store.list().length, { timeout: 15_000 }).toBe(1);
    expect(d.store.list()[0]!.comment).toBe('Make this button full width on mobile');
    await expect.poll(async () => (await stored(env))[0]?.status).toBe('pending');

    // Remembered for the next note.
    await env.page.click('[data-testid="filters"] h2');
    await expect(tb.locator('[data-field="mcp-send-now"]')).toBeChecked();
  });

  test('steps aside when the npm toolbar is on the page', async () => {
    env = await launch();
    await env.page.evaluate(() => document.documentElement.setAttribute('data-agentic-ui-toolbar', '0.1'));
    await activate(env);
    await env.page.waitForTimeout(800);
    await expect(toolbar(env.page)).toHaveCount(0);
  });

  test('removes its toolbar if the npm toolbar loads later', async () => {
    env = await launch();
    await activate(env);
    await expect(toolbar(env.page)).toHaveCount(1);
    await env.page.evaluate(() => document.documentElement.setAttribute('data-agentic-ui-toolbar', '0.1'));
    await expect(toolbar(env.page)).toHaveCount(0);
  });

  test('a second click toggles annotate mode', async () => {
    env = await launch();
    await activate(env);
    const btn = toolbar(env.page).locator('[data-action="annotate"]');
    await expect(btn).toHaveAttribute('aria-pressed', 'true');
    await activate(env);
    await expect(btn).toHaveAttribute('aria-pressed', 'false');
    await expect(toolbar(env.page)).toHaveCount(1);
  });

  test('the side panel exports from its Notes tab, not a tab of its own', async () => {
    env = await launch();
    await activate(env);
    await addNote(env.page, '[data-testid="filter-apply"]', 'Make this full width on mobile');
    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    await expect(panel.getByRole('tab', { name: 'Export' })).toHaveCount(0);
    await panel.locator('#tab-notes').click();
    const opened = env.context.waitForEvent('page');
    // Under the site's notes, with the send buttons.
    await panel.locator('[data-handler="export"]').click();
    const exp = await opened;
    await exp.waitForLoadState();
    await expect(exp.getByRole('heading', { name: 'Export comments' })).toBeVisible();
    await expect(exp.getByText('1 comment will be exported.')).toBeVisible();
  });

  test('exports comments as a PDF and a spreadsheet, and leaves them as drafts', async () => {
    env = await launch();
    await activate(env);
    await addNote(env.page, '[data-testid="filter-apply"]', 'Make this full width on mobile');
    await addNote(env.page, '[data-testid="filters"] h2', 'العنوان صغير جدا'); // right-to-left text
    await expect(toolbar(env.page).locator('.pin')).toHaveCount(2);

    // The export page for this site (the side panel's Export opens it; the toolbar has no Export button).
    await expect(toolbar(env.page).locator('[data-handler="export"]')).toHaveCount(0);
    const exp = await env.context.newPage();
    await exp.goto(`chrome-extension://${env.id}/export.html?site=${encodeURIComponent(APP)}`);
    await expect(exp.getByText('2 comments will be exported.')).toBeVisible();

    const save = async (format: string) => {
      await exp.getByRole('radio', { name: new RegExp(format) }).check();
      const download = exp.waitForEvent('download');
      await exp.getByRole('button', { name: 'Export', exact: true }).click();
      const d = await download;
      return { name: d.suggestedFilename(), bytes: (await import('node:fs')).readFileSync((await d.path())!) };
    };

    const pdf = await save('PDF report');
    expect(pdf.name).toMatch(/^comments-localhost-5121-\d{4}-\d{2}-\d{2}\.pdf$/);
    const text = pdf.bytes.toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toMatch(/\/Count [1-9]/);
    // Each page is a JPEG drawn by the browser.
    expect(text).toContain('/Filter /DCTDecode');
    expect(pdf.bytes.indexOf(Buffer.from([0xff, 0xd8, 0xff]))).toBeGreaterThan(0);
    await expect(exp.getByText(/Saved comments-localhost-.*\.pdf/)).toBeVisible();

    const sheet = await save('Spreadsheet');
    // No screenshots in the test build's capture here would make it a plain .csv; either way it reads back.
    if (sheet.name.endsWith('.zip')) {
      const file = path.join(mkdtempSync(path.join(tmpdir(), 'aui-export-')), sheet.name);
      (await import('node:fs')).writeFileSync(file, sheet.bytes);
      const { execFileSync } = await import('node:child_process');
      const names = JSON.parse(execFileSync('python3', ['-I', '-c', 'import zipfile,sys,json; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps(z.namelist()))', file]).toString()) as string[];
      expect(names[0]).toMatch(/\.csv$/);
      expect(names.slice(1).every((n) => n.startsWith('screenshots/'))).toBe(true);
    } else {
      expect(sheet.name).toMatch(/\.csv$/);
      expect(sheet.bytes.toString('utf8')).toContain('العنوان صغير جدا');
    }

    // Exporting doesn't change the comments.
    const notes = await stored(env);
    expect(notes.map((n) => n.status)).toEqual(['draft', 'draft']);
    expect(notes.every((n) => !n.sentTo?.length)).toBe(true);
  });

  test('select text, click Comment, and the note marks those words', async () => {
    env = await launch();
    await activate(env);
    const tb = toolbar(env.page);
    // Outside annotate mode, the page's text can be selected as usual.
    await tb.locator('[data-action="annotate"]').click();
    await expect(tb.locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'false');
    // Double-click the word itself (the heading's box is wider than its text).
    await env.page.dblclick('[data-testid="title"]', { position: { x: 12, y: 12 } });
    expect(await env.page.evaluate(() => getSelection()?.toString().trim())).toBe('Orders');
    const ask = tb.locator('[data-action="comment-selection"]');
    await expect(ask).toBeVisible();
    // The button sits above the word, or below it when the word is at the top of the window; never on it.
    const word = await env.page.evaluate(() => { const r = getSelection()!.getRangeAt(0).getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; });
    const btn = (await ask.boundingBox())!;
    expect(btn.y + btn.height <= word.top + 1 || btn.y >= word.bottom - 1).toBe(true);
    await ask.click();
    await tb.locator('textarea').fill('Call this page "Your orders"');
    await tb.getByRole('button', { name: 'Add note' }).click();

    await expect.poll(async () => (await stored(env)).length).toBe(1);
    const [n] = await stored(env);
    expect(n!.target).toMatchObject({ kind: 'text', text: 'Orders' });
    expect(n!.screenshot?.dataUrl).toMatch(/^data:image\//);
    await expect(tb.locator('.mark').first()).toBeVisible();
    await expect(tb.locator('.pin')).toHaveCount(1);
    // After a reload the words are found again.
    await env.page.reload();
    await env.page.waitForSelector('[data-testid="filter-apply"]');
    await activate(env);
    await expect(toolbar(env.page).locator('.mark').first()).toBeVisible();
  });

  test('stays open on the tab across the site\'s pages until closed', async () => {
    env = await launch();
    await activate(env);
    const tb = toolbar(env.page);
    await expect(tb.locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'true');
    await tb.locator('[data-action="annotate"]').click();

    // A full page load on the same site: the toolbar comes back by itself, not annotating.
    await env.page.goto(`${APP}/?page=2`);
    await env.page.waitForSelector('[data-testid="filter-apply"]');
    await expect(tb.locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'false');

    // Closed: gone now and on the next page, until the icon is clicked again.
    await tb.locator('[data-action="close"]').click();
    await expect(tb.locator('[data-action="annotate"]')).toHaveCount(0);
    await env.page.goto(`${APP}/?page=3`);
    await env.page.waitForSelector('[data-testid="filter-apply"]');
    await env.page.waitForTimeout(500);
    await expect(tb.locator('[data-action="annotate"]')).toHaveCount(0);
    await activate(env);
    await expect(tb.locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'true');
  });

  test('notes include the details ticked in settings, and nothing that is off', async () => {
    env = await launch(APP, '/?tab=billing&secret=1');
    await setSite(env, { keepParams: ['tab'], pageValues: 'Role = window.__TEST_USER__.role' });
    // Settings: turn the HTML snippet on, the browser off.
    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html#details`);
    await options.locator('[data-detail="html"]').check();
    await options.locator('[data-detail="browser"]').uncheck();
    await expect(options.getByText("Saved. New notes include what's on.")).toBeVisible();
    await options.close();

    await activate(env);
    await expect(toolbar(env.page).locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'true');
    // The test server answers every path, so the API failure is staged.
    await env.page.route('**/api/orders', (r) => r.fulfill({ status: 500, body: '{}' }));
    // Things go wrong on the page after the toolbar opened.
    await env.page.evaluate(async () => {
      (window as unknown as { __TEST_USER__: unknown }).__TEST_USER__ = { role: 'admin' };
      console.error(new TypeError('Cannot read properties of undefined (reading \'price\')'));
      await fetch('/api/orders').catch(() => {});
    });
    await addNote(env.page, '[data-testid="filter-apply"]', 'Button does nothing');
    await expect.poll(async () => (await stored(env)).length).toBe(1);
    const d = (await stored(env))[0]!.details as Record<string, any>;

    expect(d.browser).toBeUndefined(); // off
    expect(d.display.window.width).toBeGreaterThan(0);
    expect(d.locale.timeZone).toBeTruthy();
    expect(d.errors[0].message).toContain("TypeError: Cannot read properties of undefined (reading 'price')");
    expect(d.requests.some((r: { url: string; status: number }) => r.url === '/api/orders' && r.status === 500)).toBe(true);
    expect(d.query).toEqual({ tab: 'billing' }); // "secret" is never kept
    expect(d.pageValues).toEqual({ Role: 'admin' });
    expect(d.element.accessibility).toMatchObject({ role: 'button', name: 'Apply filters' });
    expect(d.element.accessibility.contrast).toBeGreaterThan(1);
    expect(d.element.context.heading).toBe('Filters');
    expect(d.element.html).toContain('Apply filters');

    // The side panel shows them under "What note 1 carries".
    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    await panel.getByRole('tab', { name: 'Notes' }).click();
    await expect(panel.getByText('What note 1 carries')).toBeVisible();
    const row = (label: string) => panel.locator('dl.kv dt', { hasText: new RegExp(`^${label}$`) }).locator('xpath=following-sibling::dd[1]');
    await expect(row('URL parameters')).toHaveText('tab=billing');
    await expect(row('Errors')).toHaveText(/^TypeError/);
    await expect(row('Element')).toHaveText('[data-testid="filter-apply"]');
  });

  test('several notes on one element share a circle with their count; clicking it opens them, a click elsewhere closes them', async () => {
    env = await launch();
    await activate(env);
    await addNote(env.page, '[data-testid="filter-apply"]', 'First on Apply');
    await addNote(env.page, '[data-testid="filter-apply"]', 'Second on Apply');
    await addNote(env.page, '[data-testid="filter-apply"]', 'Third on Apply');
    const tb = toolbar(env.page);
    const cluster = tb.locator('.pin.cluster');
    await expect(cluster).toHaveText('3');
    await expect(cluster).toHaveAttribute('aria-label', '3 notes on this element. Click to show them.');
    await expect(tb.locator('.pin:not(.cluster):visible')).toHaveCount(0);

    // Open: the three pins, stacked, and no circle.
    await cluster.click();
    await expect(cluster).toHaveCount(0);
    const pins = tb.locator('.pin:not(.cluster):visible');
    await expect(pins).toHaveText(['1', '2', '3']);
    const ys = await pins.evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
    for (const gap of [ys[1]! - ys[0]!, ys[2]! - ys[1]!]) expect(Math.abs(gap - 28)).toBeLessThanOrEqual(2);
    await pins.nth(1).click();
    await expect(tb.locator('.popover textarea')).toHaveValue('Second on Apply');

    // Escape closes the card, then the group.
    await env.page.keyboard.press('Escape');
    await expect(tb.locator('.popover')).toBeHidden();
    await expect(pins).toHaveCount(3);
    await env.page.keyboard.press('Escape');
    await expect(cluster).toHaveText('3');

    // A click elsewhere on the page closes it too.
    await cluster.click();
    await expect(pins).toHaveCount(3);
    await env.page.mouse.click(600, 400);
    await expect(cluster).toHaveText('3');
  });

  test('pins stay with their element: none at the screen edge when it scrolls away, none on other pages; the side panel shows a note on its page', async () => {
    env = await launch();
    await activate(env);
    await addNote(env.page, '[data-testid="filter-apply"]', 'Apply does nothing');
    const tb = toolbar(env.page);
    const pin = tb.locator('.pin').first();
    await expect(pin).toBeVisible();

    // Scrolled past the element: its pin hides rather than sticking to the top of the screen.
    await env.page.evaluate(() => { const s = document.createElement('div'); s.id = 'spacer'; s.style.height = '3000px'; document.body.append(s); window.scrollTo(0, 2000); });
    await expect(pin).toBeHidden();
    await env.page.evaluate(() => window.scrollTo(0, 0));
    await expect(pin).toBeVisible();

    // Another page of the site with the same element: the note isn't attached there.
    await env.page.evaluate(() => history.pushState({}, '', '/invoices'));
    await expect(tb.locator('.pin')).toHaveCount(0);
    await env.page.evaluate(() => history.pushState({}, '', '/'));
    await expect(tb.locator('.pin')).toHaveCount(1);
    await env.page.keyboard.press('Escape');

    // Hash-routed pages share a path: a note made on #/orders isn't on #/invoices, where the same button is.
    await env.page.evaluate(() => { location.hash = '#/orders'; });
    if ((await tb.locator('[data-action="annotate"]').getAttribute('aria-pressed')) !== 'true') await tb.locator('[data-action="annotate"]').click();
    await addNote(env.page, '[data-testid="filter-apply"]', 'Orders only');
    // Two notes on the button here: one circle with 2.
    await expect(tb.locator('.pin.cluster')).toHaveText('2');
    await env.page.evaluate(() => { location.hash = '#/invoices'; });
    await expect(tb.locator('.pin.cluster')).toHaveCount(0);
    await expect(tb.locator('.pin:visible')).toHaveCount(1);
    await env.page.evaluate(() => { location.hash = '#/orders'; });
    await expect(tb.locator('.pin.cluster')).toHaveText('2');
    await env.sw.evaluate(async (key) => {
      const list = (await chrome.storage.local.get(key))[key] as Array<{ comment: string }>;
      await chrome.storage.local.set({ [key]: list.filter((a) => a.comment !== 'Orders only') });
    }, `agentic-ui:${APP}:annotations`);
    await env.page.evaluate(() => history.pushState({}, '', '/'));
    await expect(tb.locator('.pin')).toHaveCount(1);
    await env.page.keyboard.press('Escape');

    // The side panel's Show on page scrolls to the element and opens the note's card.
    await env.page.evaluate(() => { document.body.prepend(Object.assign(document.createElement('div'), { style: 'height: 3000px' })); window.scrollTo(0, 0); });
    await expect(tb.locator('.popover')).toBeHidden();
    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    await panel.getByRole('tab', { name: 'Notes' }).click();
    await expect(panel.getByText('What note 1 carries')).toBeVisible();
    await panel.locator('[data-action="show-on-page"]').click();
    await expect(tb.locator('.popover textarea')).toHaveValue('Apply does nothing');

    // A done note too, straight from its row in the list.
    await env.page.keyboard.press('Escape');
    await env.sw.evaluate(async (key) => {
      const list = (await chrome.storage.local.get(key))[key] as Array<Record<string, unknown>>;
      await chrome.storage.local.set({ [key]: list.map((a) => ({ ...a, status: 'resolved', reply: 'Fixed' })) });
    }, `agentic-ui:${APP}:annotations`);
    await env.page.evaluate(() => window.scrollTo(0, 0));
    await expect(tb.locator('.popover')).toBeHidden();
    await panel.locator('.note-item [data-action="locate"]').first().click();
    await expect(tb.locator('.popover textarea')).toHaveValue('Apply does nothing');
    await expect.poll(() => env.page.evaluate(() => {
      const r = document.querySelector('[data-testid="filter-apply"]')!.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight;
    })).toBe(true);
    await panel.close();
  });

  test('the Notes button opens the side panel on this site\'s notes, filtered to the site', async () => {
    env = await launch();
    await activate(env);
    await addNote(env.page, '[data-testid="filter-apply"]', 'First note');
    await addNote(env.page, '[data-testid="title"]', 'Second note');
    await expect.poll(async () => (await stored(env)).length).toBe(2);
    // Another site's note, from earlier.
    await env.sw.evaluate(async () => {
      await chrome.storage.local.set({ 'agentic-ui:https://other.example.com:annotations': [{
        schemaVersion: 1, id: 'other', createdAt: new Date().toISOString(), comment: 'On another site', status: 'draft',
        page: { url: 'https://other.example.com/', title: 'Other', viewport: { width: 1, height: 1, dpr: 1 }, colorScheme: 'light' },
        target: { kind: 'element', elements: [{ selector: 'h1', tag: 'h1', rect: { x: 0, y: 0, width: 1, height: 1 }, anchors: {} }] },
      }] });
    });
    // The panel was last left on another tab.
    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    await panel.getByRole('tab', { name: 'Team' }).click();

    await env.page.bringToFront();
    await toolbar(env.page).locator('[data-action="list"]').click();
    // The request the panel follows: the Notes tab, for this site.
    await expect.poll(async () => (await env.sw.evaluate(() => chrome.storage.session.get('agentic-ui:panel-request')))['agentic-ui:panel-request'])
      .toMatchObject({ tab: 'notes', origin: APP });
    // An open panel switches right away, to the site's first draft.
    await expect(panel.getByRole('tab', { name: 'Notes' })).toHaveAttribute('aria-selected', 'true');
    await expect(panel.locator('.note[aria-pressed="true"]')).toContainText('First note');
    // Only this site's notes, with the filter set to it.
    const filter = panel.getByLabel('Site', { exact: true });
    await expect(filter).toHaveValue(APP);
    await expect(panel.locator('.note')).toHaveCount(2);
    // Export beside the filter: for the site chosen, opening its export page.
    const exportSite = panel.locator('[data-action="export-site"]');
    await expect(exportSite).toBeEnabled();
    const opened = env.context.waitForEvent('page');
    await exportSite.click();
    const exp = await opened;
    await exp.waitForLoadState();
    expect(exp.url()).toContain(`export.html?site=${encodeURIComponent(APP)}`);
    await exp.close();
    // Every site again: Export waits for a site.
    await filter.selectOption('');
    await expect(exportSite).toBeDisabled();
    await expect(panel.locator('.note')).toHaveCount(3);
    await expect(panel.locator('.note', { hasText: 'On another site' })).toBeVisible();
    // The other site alone, its activity too: folded under its notes, in the same tab.
    await filter.selectOption('https://other.example.com');
    await expect(panel.getByRole('tab', { name: 'Activity' })).toHaveCount(0);
    const activity = panel.locator('details.activity');
    await expect(activity).toHaveCount(1);
    await expect(panel.locator('.event')).toBeHidden();
    await activity.locator('summary').click();
    await expect(panel.locator('.event')).toHaveCount(1);
    await expect(panel.locator('.event')).toContainText('On another site');
    // Still open after a redraw (every site again).
    await filter.selectOption('');
    await expect(panel.locator('details.activity[data-origin="https://other.example.com"]')).toHaveAttribute('open', '');
  });

  test('the toolbar has no Export button or switch: export is in the side panel', async () => {
    env = await launch();
    await activate(env);
    const tb = toolbar(env.page);
    await addNote(env.page, '[data-testid="filter-apply"]', 'Export me');
    await expect(tb.locator('[data-handler="clipboard"]')).toBeVisible();
    await expect(tb.locator('[data-handler="export"]')).toHaveCount(0);
    await tb.locator('[data-action="settings"]').click();
    await expect(tb.getByRole('heading', { name: 'Send to' })).toBeVisible();
    await expect(tb.locator('[data-handler-toggle="clipboard"]')).toHaveCount(1);
    await expect(tb.locator('[data-handler-toggle="export"]')).toHaveCount(0);
  });

  test('the chosen annotation color is used for pins and the screenshot outline', async () => {
    env = await launch();
    await activate(env);
    const tb = toolbar(env.page);
    await tb.locator('[data-action="settings"]').click();
    await tb.getByRole('radio', { name: 'Red' }).click();
    await expect(tb.getByRole('radio', { name: 'Red' })).toHaveAttribute('aria-checked', 'true');
    // Synced with the other toolbar settings.
    await expect.poll(async () => ((await env.sw.evaluate(() => chrome.storage.sync.get('agentic-ui:toolbar:settings')))['agentic-ui:toolbar:settings'] as { color?: string } | undefined)?.color).toBe('#e5484d');
    await tb.locator('[data-action="settings"]').click();

    await addNote(env.page, '[data-testid="filter-apply"]', 'Red note');
    const pin = tb.locator('.pin').first();
    // The pin's gradient is built from the chosen color.
    await expect.poll(() => pin.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain('rgb(229, 72, 77)');
    // The saved screenshot's outline is red too.
    await expect.poll(async () => (await stored(env))[0]?.screenshot?.dataUrl).toBeTruthy();
    const dataUrl = (await stored(env))[0]!.screenshot.dataUrl as string;
    const reds = await env.page.evaluate(async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0);
      const px = g.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < px.length; i += 4) if (Math.abs(px[i]! - 229) < 20 && Math.abs(px[i + 1]! - 72) < 20 && Math.abs(px[i + 2]! - 77) < 20) n++;
      return n;
    }, dataUrl);
    expect(reds).toBeGreaterThan(100);
  });

  test('a note on several elements outlines each of them in the screenshot', async () => {
    env = await launch();
    await activate(env);
    const tb = toolbar(env.page);
    await tb.locator('[data-action="settings"]').click();
    await tb.getByRole('radio', { name: 'Red' }).click();
    await tb.locator('[data-action="settings"]').click();
    await expect(tb.locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'true');
    await env.page.click('[data-testid="filter-apply"]', { modifiers: ['Shift'] });
    await env.page.click('[data-testid="title"]', { modifiers: ['Shift'] });
    await env.page.keyboard.press('Enter');
    await tb.locator('textarea').fill('Align');
    await tb.getByRole('button', { name: 'Add note' }).click();
    await expect.poll(async () => (await stored(env))[0]?.screenshot?.dataUrl).toBeTruthy();
    const dataUrl = (await stored(env))[0]!.screenshot.dataUrl as string;
    // Red outline pixels just right of each element: the first one used to be left out.
    const rects = await env.page.evaluate(() => ['filter-apply', 'title'].map((id) => {
      const r = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, vw: innerWidth };
    }));
    const reds = await env.page.evaluate(async ([src, rs]) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const c = document.createElement('canvas');
      c.width = img.width; c.height = img.height;
      const g = c.getContext('2d')!;
      g.drawImage(img, 0, 0);
      return rs.map((r) => {
        const k = img.width / r.vw;
        const px = g.getImageData(Math.round((r.x + r.w + 2) * k), Math.round(r.y * k), Math.max(1, Math.round(6 * k)), Math.max(1, Math.round(r.h * k))).data;
        let n = 0;
        for (let i = 0; i < px.length; i += 4) if (Math.abs(px[i]! - 229) < 30 && Math.abs(px[i + 1]! - 72) < 30 && Math.abs(px[i + 2]! - 77) < 30) n++;
        return n;
      });
    }, [dataUrl, rects] as const);
    expect(reds[0]).toBeGreaterThan(5);
    expect(reds[1]).toBeGreaterThan(5);
  });

  test('a pin stays put under the cursor and opens its note', async () => {
    env = await launch();
    await activate(env);
    await addNote(env.page, '[data-testid="filter-apply"]', 'Make this full width');
    const pin = toolbar(env.page).locator('.pin').first();
    await expect(pin).toBeVisible();
    const center = async () => { const b = (await pin.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
    const before = await center();
    await env.page.mouse.move(before.x, before.y, { steps: 5 });
    await env.page.waitForTimeout(700); // past the hover animation and a redraw
    // It grows and lifts a pixel on hover but stays under the cursor (a `scale` once flung it 10-100+ px away).
    const after = await center();
    expect(Math.abs(after.x - before.x)).toBeLessThan(2);
    expect(Math.abs(after.y - before.y)).toBeLessThan(2);
    await env.page.mouse.down();
    await env.page.mouse.up();
    await expect(toolbar(env.page).locator('textarea')).toHaveValue('Make this full width');
  });
});

// The spike: adapters in the main world answer the toolbar in the isolated world on each fixture.
for (const fx of [
  { name: 'Vite + React 18 (_debugSource)', app: 'http://localhost:5122', path: '/', component: 'Button', file: /Button\.tsx$/, hierarchy: ['FilterPanel', 'Button'] },
  { name: 'Next.js App Router (_debugStack + source maps)', app: 'http://localhost:5123', path: '/orders', component: 'Button', file: /Button\.tsx$/, hierarchy: ['FilterPanel', 'Button'] },
  { name: 'Vite + Vue 3 (__vueParentComponent)', app: 'http://localhost:5141', path: '/', component: 'BaseButton', file: /^src\/ui\/BaseButton\.vue$/, hierarchy: ['App', 'FilterPanel', 'BaseButton'] },
  { name: 'Vite + Svelte 5 (__svelte_meta)', app: 'http://localhost:5142', path: '/', component: 'Button', file: /^src\/ui\/Button\.svelte$/, hierarchy: ['App', 'FilterPanel', 'Button'] },
  { name: 'Angular 22 dev mode (window.ng)', app: 'http://localhost:5143', path: '/', component: 'ButtonComponent', file: undefined, hierarchy: ['AppComponent', 'FilterPanelComponent', 'ButtonComponent'] },
  { name: 'Vue 3 staging build (build plugin attributes)', app: 'http://localhost:5151', path: '/', component: 'BaseButton', file: /^src\/ui\/BaseButton\.vue$/, line: 2, framework: 'attributes', hierarchy: ['App', 'FilterPanel', 'BaseButton'] },
  { name: 'Svelte 5 staging build (build plugin attributes)', app: 'http://localhost:5152', path: '/', component: 'Button', file: /^src\/ui\/Button\.svelte$/, line: 5, framework: 'attributes', hierarchy: ['App', 'FilterPanel', 'Button'] },
  { name: 'Angular CLI ng serve (AOT debug info)', app: 'http://localhost:5144', path: '/', component: 'ButtonComponent', file: /^src\/app\/ui\/button\.component\.ts$/, line: 7, framework: 'angular', hierarchy: ['AppComponent', 'FilterPanelComponent', 'ButtonComponent'] },
  { name: 'Angular CLI staging build (optimization.scripts: false)', app: 'http://localhost:5153', path: '/', component: 'ButtonComponent', file: /^src\/app\/ui\/button\.component\.ts$/, line: 7, framework: 'angular', hierarchy: ['AppComponent', 'FilterPanelComponent', 'ButtonComponent'] },
]) {
  test(`adapters across worlds: ${fx.name}`, async () => {
    const env = await launch(fx.app, fx.path);
    try {
      await activate(env, fx.app);
      await addNote(env.page, '[data-testid="filter-apply"]', 'Bigger');
      await expect.poll(async () => (await stored(env, fx.app)).length, { timeout: 15_000 }).toBe(1);
      const el = (await stored(env, fx.app))[0]!.target.elements[0];
      expect(el.component.name).toBe(fx.component);
      expect(el.component.hierarchy).toEqual(expect.arrayContaining(fx.hierarchy));
      if (fx.file) expect(el.component.source?.file).toMatch(fx.file);
      else expect(el.component.source).toBeUndefined(); // JIT: no debug info, so names only
      if ('line' in fx) expect(el.component.source?.line).toBe(fx.line);
      if ('framework' in fx) expect(el.component.framework).toBe(fx.framework);
    } finally {
      await env.context.close();
    }
  });
}

// ---- A fake Jira Cloud ----

interface JiraCall { method: string; path: string; headers: IncomingMessage['headers']; body: string }

/** A local model server (the Ollama API) that drafts the same ticket every time. */
async function fakeModel() {
  const prompts: Array<Record<string, any>> = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (req.url?.startsWith('/api/chat')) prompts.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
      res.end(JSON.stringify({ message: { content: JSON.stringify({
        question: '', options: [], title: 'Apply filters button too narrow on mobile', summary: 'The Apply filters button is too narrow.',
        expected: 'Full width below 640px', actual: 'Fixed 120px width, text wraps', steps: ['Open the filters'],
        severity: 'High', severityReason: 'Hard to tap on phones', type: 'Visual',
      }) } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, prompts, close: () => new Promise<void>((r) => server.close(() => r())) };
}

async function fakeJira(opts: { failCreateAfter?: number } = {}) {
  const calls: JiraCall[] = [];
  let issue = 141;
  let creates = 0;
  const state = { failCreateAfter: opts.failCreateAfter, teamIssues: [] as unknown[], refuseDelete: false };
  /**
   * Issues that change: picked, released, moved. The search shows them as Jira would to the
   * tester (acc-tess): unassigned, or assigned to them.
   */
  type Person = { accountId: string; displayName: string };
  type Status = 'To Do' | 'In Progress' | 'In Review' | 'Done';
  const live = new Map<string, { status: Status; assignee: Person | null; reporter?: Person; comments?: string[]; attachments?: Array<{ id: string; filename: string }>; notes: unknown[]; history: Array<{ from: string | null; to: string | null; toString: string | null }> }>();
  let attachmentId = 900;
  const PEOPLE: Person[] = [{ accountId: 'acc-tess', displayName: 'Tess Tester' }, { accountId: 'acc-ada', displayName: 'Ada Lovelace' }];
  const category = (s: string) => ({ name: s, statusCategory: { key: s === 'To Do' ? 'new' : s === 'Done' ? 'done' : 'indeterminate' } });
  const MOVES: Record<string, Status> = { 11: 'To Do', 21: 'In Progress', 41: 'In Review', 31: 'Done' };
  /** Issue properties the extension stored, by issue key. */
  const properties = new Map<string, unknown>();
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x');
      calls.push({ method: req.method ?? 'GET', path: url.pathname, headers: req.headers, body: Buffer.concat(chunks).toString('latin1') });
      const json = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (req.headers.authorization !== `Basic ${Buffer.from('tester@example.com:secret-token').toString('base64')}`) return json(401, {});
      if (url.pathname === '/rest/api/3/myself') return json(200, { accountId: 'acc-tess', displayName: 'Tess Tester' });
      const one = /^\/rest\/api\/3\/issue\/(SHOP-\d+)(\/assignee|\/changelog|\/transitions|\/comment)?$/.exec(url.pathname);
      const it = one ? live.get(one[1]!) : undefined;
      if (it) {
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, any> : {};
        if (!one![2] && req.method === 'GET') return json(200, { key: one![1], fields: { status: category(it.status), assignee: it.assignee, reporter: it.reporter ?? PEOPLE[1], attachment: it.attachments ?? [] } });
        if (one![2] === '/comment' && req.method === 'POST') { (it.comments ??= []).push(JSON.stringify(body.body)); return json(201, {}); }
        if (one![2] === '/assignee' && req.method === 'PUT') {
          const to = PEOPLE.find((p) => p.accountId === body.accountId) ?? null;
          it.history.push({ from: it.assignee?.accountId ?? null, to: to?.accountId ?? null, toString: to?.displayName ?? null });
          it.assignee = to;
          res.writeHead(204); res.end(); return;
        }
        if (one![2] === '/changelog') return json(200, { values: it.history.map((h) => ({ items: [{ field: 'assignee', fieldId: 'assignee', ...h }] })), total: it.history.length });
        if (one![2] === '/transitions' && req.method === 'GET') {
          return json(200, { transitions: Object.entries(MOVES).map(([id, to]) => ({ id, name: to, to: category(to) })) });
        }
        if (one![2] === '/transitions' && req.method === 'POST') { it.status = MOVES[body.transition.id]!; res.writeHead(204); res.end(); return; }
      }
      if (url.pathname === '/rest/api/3/user/assignable/search') {
        return json(200, [
          { accountId: 'acc-ada', displayName: 'Ada Lovelace', active: true, accountType: 'atlassian' },
          { accountId: 'acc-sam', displayName: 'Sam Rivera', active: true, accountType: 'atlassian' },
        ]);
      }
      if (url.pathname === '/rest/api/3/attachment/meta') return json(200, { enabled: true, uploadLimit: 10_000_000 });
      if (url.pathname === '/rest/api/3/project/search') return json(200, { values: [{ key: 'SHOP', name: 'Shop' }], isLast: true });
      if (url.pathname === '/rest/api/3/project/SHOP/statuses') return json(200, [{ statuses: ['To Do', 'In Progress', 'In Review', 'Done'].map(category) }]);
      if (url.pathname === '/rest/api/3/issue/createmeta/SHOP/issuetypes') return json(200, { issueTypes: [{ id: '10001', name: 'Bug' }] });
      if (url.pathname === '/rest/api/3/issue/createmeta/SHOP/issuetypes/10001') return json(200, { fields: [], total: 0 });
      if (req.method === 'POST' && url.pathname === '/rest/api/3/issue') {
        creates++;
        if (state.failCreateAfter !== undefined && creates > state.failCreateAfter) return json(500, { errorMessages: ['Jira is down'] });
        return json(201, { key: `SHOP-${++issue}` });
      }
      if (req.method === 'POST' && /^\/rest\/api\/3\/issue\/SHOP-\d+\/attachments$/.test(url.pathname)) {
        const to = live.get(url.pathname.split('/')[5]!);
        if (to) for (const [, name] of Buffer.concat(chunks).toString('latin1').matchAll(/filename="([^"]+)"/g)) (to.attachments ??= []).push({ id: String(++attachmentId), filename: name! });
        return json(200, []);
      }
      const gone = /^\/rest\/api\/3\/attachment\/(\d+)$/.exec(url.pathname);
      if (req.method === 'DELETE' && gone) {
        for (const x of live.values()) x.attachments = x.attachments?.filter((f) => f.id !== gone[1]);
        res.writeHead(204); res.end(); return;
      }
      if (req.method === 'PUT' && /^\/rest\/api\/3\/issue\/SHOP-\d+$/.test(url.pathname)) { res.writeHead(204); res.end(); return; }
      if (req.method === 'DELETE' && /^\/rest\/api\/3\/issue\/SHOP-\d+$/.test(url.pathname)) {
        if (state.refuseDelete) return json(403, { errorMessages: ['You do not have permission to delete issues in this project.'] });
        res.writeHead(204); res.end(); return;
      }
      const prop = /^\/rest\/api\/3\/issue\/(SHOP-\d+)\/properties\/agentic-ui$/.exec(url.pathname);
      if (req.method === 'PUT' && prop) { properties.set(prop[1]!, JSON.parse(Buffer.concat(chunks).toString('utf8'))); return json(200, {}); }
      if (req.method === 'POST' && url.pathname === '/rest/api/3/search/jql') {
        const { jql } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { jql: string };
        if (jql.startsWith('key in')) return json(200, { issues: [] });
        const filed = [...properties].map(([key, v]) => ({ key, fields: { status: { name: 'To Do', statusCategory: { key: 'new' } }, assignee: null }, properties: { 'agentic-ui': v } }));
        const changing = [...live]
          .filter(([, i]) => i.status !== 'Done' && (!i.assignee || i.assignee.accountId === 'acc-tess' || i.reporter?.accountId === 'acc-tess'))
          .map(([key, i]) => ({
            key, fields: { status: category(i.status), assignee: i.assignee, reporter: i.reporter ?? PEOPLE[1] }, properties: { 'agentic-ui': { v: 1, notes: i.notes } },
          }));
        return json(200, { issues: [...state.teamIssues, ...filed, ...changing] });
      }
      json(404, { errorMessages: ['not found'] });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const site = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { site, calls, state, properties, live, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test.describe('Jira from staging', () => {
  let env: Env;
  let jiraApi: Awaited<ReturnType<typeof fakeJira>> | undefined;
  test.afterEach(async () => { await env?.context.close(); await jiraApi?.close(); jiraApi = undefined; });

  test('a tester sets up Jira from the generated form, files notes from two pages, and a resend never duplicates', async () => {
    env = await launch();
    jiraApi = await fakeJira({ failCreateAfter: 1 });
    await setSite(env, { env: 'staging', handlers: ['clipboard', 'jira'] });

    // Settings form generated from the Jira handler's schema.
    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html#handler-jira`);
    const form = options.locator('#handler-jira');
    await form.getByLabel('Jira site').fill(jiraApi.site);
    await form.getByLabel('Email').fill('tester@example.com');
    await form.getByLabel('API token').fill('secret-token');
    // Cloud ID is only for scoped tokens.
    await expect(form.getByLabel('Cloud ID', { exact: true })).toBeHidden();
    await form.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(form.getByText('Connected as Tess Tester.')).toBeVisible();
    await form.getByLabel('Project', { exact: true }).selectOption('SHOP');
    // Choosing the project loads its issue types and people.
    await expect(form.getByLabel('Issue type', { exact: true }).locator('option', { hasText: 'Bug' })).toHaveCount(1);
    await form.getByLabel('Issue type', { exact: true }).selectOption('10001');
    await form.getByLabel('Default assignee', { exact: true }).selectOption('acc-ada');
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form.getByText('Saved.')).toBeVisible();
    // The token stays local and never syncs.
    const syncStore = await env.sw.evaluate(() => chrome.storage.sync.get('handler:jira'));
    expect(JSON.stringify(syncStore)).not.toContain('secret-token');
    expect(syncStore['handler:jira']).toMatchObject({ project: 'SHOP', issueType: '10001', site: jiraApi.site, assignee: 'acc-ada' });
    await options.close();

    // Two notes on two pages: the drafts are kept per site across navigation.
    await activate(env);
    await expect(toolbar(env.page).locator('.badge')).toHaveText('staging');
    await addNote(env.page, '[data-testid="filter-apply"]', 'Make this button full width on mobile');
    await expect.poll(async () => (await stored(env)).length).toBe(1);
    await env.page.goto(`${APP}/?page=2`);
    await env.page.waitForSelector('[data-testid="filter-apply"]');
    await activate(env);
    await expect(toolbar(env.page).locator('.pin')).toHaveCount(1); // the first note's pin comes back
    await addNote(env.page, '[data-testid="filters"] h2', 'Heading should be bolder');
    await expect.poll(async () => (await stored(env)).length).toBe(2);

    // Send from the side panel. Jira fails on the second issue.
    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    await panel.getByRole('button', { name: 'Send to Jira (2)' }).click();
    await expect(panel.getByText(/Created 1 of 2 issues, then: Jira returned 500/)).toBeVisible();
    await expect(panel.getByRole('link', { name: 'SHOP-142' }).first()).toBeVisible();

    // Jira recovers: sending again files only the note that failed.
    jiraApi.state.failCreateAfter = undefined;
    await panel.getByRole('button', { name: 'Send to Jira (1)' }).click();
    await expect(panel.getByText('Filed 1 Jira issue: SHOP-143.')).toBeVisible();
    await expect(panel.getByRole('link', { name: 'SHOP-143' }).first()).toBeVisible();
    const created = jiraApi.calls.filter((c) => c.method === 'POST' && c.path === '/rest/api/3/issue');
    expect(created).toHaveLength(3); // 142, the failed attempt, 143: no duplicate of 142

    const first = JSON.parse(created[0]!.body) as { fields: Record<string, any> };
    expect(first.fields.summary).toBe('[UI] Button "Apply filters": Make this button full width on mobile');
    expect(first.fields.labels).toEqual(['agentic-ui', 'staging']);
    expect(first.fields.assignee).toEqual({ accountId: 'acc-ada' }); // the default from settings
    // Where the note points is stored on the issue, for teammates' pins.
    await expect.poll(() => jiraApi!.properties.has('SHOP-142')).toBe(true);
    expect((jiraApi.properties.get('SHOP-142') as { notes: Array<{ comment: string; screenshot?: unknown }> }).notes[0]).toMatchObject({ comment: 'Make this button full width on mobile' });
    expect(JSON.stringify(first.fields.description)).toContain('Agent context (annotation.json)');
    const upload = jiraApi.calls.find((c) => c.path === '/rest/api/3/issue/SHOP-142/attachments')!;
    expect(upload.headers['x-atlassian-token']).toBe('no-check');
    expect(upload.body).toContain('filename="screenshot.webp"');
    expect(upload.body).toContain('filename="annotation.json"');
    // Requests carry Basic auth and no cookies from a Jira session.
    expect(created[0]!.headers.cookie).toBeUndefined();

    // The pin on the page shows the key.
    await env.page.bringToFront();
    await expect(toolbar(env.page).locator('.pin-key').first()).toHaveText(/SHOP-14[23]/);
    const notes = await stored(env);
    expect(notes.map((n) => n.extensions?.jira?.key).sort()).toEqual(['SHOP-142', 'SHOP-143']);
    expect(notes.every((n) => n.status === 'draft' && n.sentTo?.includes('jira'))).toBe(true);
  });

  test('a note can pick its own assignee and go straight to Jira', async () => {
    env = await launch();
    jiraApi = await fakeJira();
    await setSite(env, { env: 'staging', handlers: ['clipboard', 'jira'] });
    await env.sw.evaluate(async (site) => {
      await chrome.storage.sync.set({ 'handler:jira': { site, email: 'tester@example.com', tokenKind: 'classic', project: 'SHOP', issueType: '10001', assignee: 'acc-ada', labels: 'agentic-ui', perBatch: false } });
      await chrome.storage.local.set({ 'secret:handler:jira': { token: 'secret-token' } });
    }, jiraApi.site);

    await activate(env);
    const tb = toolbar(env.page);
    await expect(tb.locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'true');
    await env.page.click('[data-testid="filter-apply"]');
    await tb.locator('textarea').fill('Use the primary color');
    // The Jira fields appear once the extension confirms Jira is set up.
    const assignee = tb.locator('[data-field="jira-assignee"]');
    await expect(assignee.locator('option', { hasText: 'Sam Rivera' })).toHaveCount(1);
    await expect(assignee.locator('option:checked')).toHaveText('Default (Ada Lovelace)');
    await assignee.selectOption('acc-sam');
    const sendNow = tb.locator('[data-field="jira-send-now"]');
    await expect(sendNow).not.toBeChecked();
    await sendNow.check();
    await tb.getByRole('button', { name: 'Add note' }).click();

    // Filed right away, assigned to the person chosen on the note.
    await expect(tb.locator('.pin-key')).toHaveText('SHOP-142');
    const create = jiraApi.calls.find((c) => c.method === 'POST' && c.path === '/rest/api/3/issue')!;
    expect((JSON.parse(create.body) as { fields: Record<string, unknown> }).fields.assignee).toEqual({ accountId: 'acc-sam' });
    const [n] = await stored(env);
    expect(n!.extensions.jiraAssignee).toEqual({ accountId: 'acc-sam', displayName: 'Sam Rivera' });

    // The checkbox remembers the choice for the next note.
    await env.page.click('[data-testid="filters"] h2');
    await expect(tb.locator('[data-field="jira-send-now"]')).toBeChecked();
    await tb.locator('textarea').press('Escape');

    // A default assignee that isn't among the project's people isn't called "project default",
    // and the list is fetched again, so changed settings show without reloading the page.
    await env.sw.evaluate(async () => {
      const { 'handler:jira': cfg } = await chrome.storage.sync.get('handler:jira');
      await chrome.storage.sync.set({ 'handler:jira': { ...(cfg as Record<string, unknown>), assignee: 'acc-gone' } });
    });
    await env.page.click('[data-testid="filters"] h2');
    await expect(tb.locator('[data-field="jira-assignee"] option', { hasText: 'Default (from settings)' })).toHaveCount(1);
    await tb.locator('textarea').fill('Draft only');
    await tb.locator('[data-field="jira-send-now"]').uncheck();
    await tb.getByRole('button', { name: 'Add note' }).click();
    await expect(tb.locator('.pin')).toHaveCount(2);

    // Editing a draft never files it: "Send to Jira now" is only for new notes.
    await tb.locator('.pin').nth(1).click();
    await expect(tb.locator('[data-field="jira-assignee"]')).toBeVisible();
    await expect(tb.locator('[data-field="jira-send-now"]')).toHaveCount(0);
    await tb.locator('textarea').press('Escape');

    // Send to Jira switched off on the toolbar: no Jira fields on the note card.
    await tb.locator('[data-action="settings"]').click();
    await tb.locator('[data-handler-toggle="jira"]').uncheck();
    await tb.locator('[data-action="settings"]').click();
    await tb.locator('.pin').nth(1).click();
    await expect(tb.locator('textarea')).toBeVisible();
    await expect(tb.locator('[data-field="jira-assignee"]')).toHaveCount(0);
  });

  test('Improve drafts the ticket with a model, the tester confirms it, and Jira gets the title and mapped priority', async () => {
    env = await launch();
    jiraApi = await fakeJira();
    // A local model server (the Ollama API), so the whole path runs: page, service worker, model, back.
    const prompts: Array<Record<string, any>> = [];
    const model = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        prompts.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
        res.end(JSON.stringify({ message: { content: JSON.stringify({
          question: '', options: [], title: 'Apply filters button too narrow on mobile', summary: 'The Apply filters button is too narrow.',
          expected: 'Full width below 640px', actual: 'Fixed 120px width, text wraps', steps: ['Open the filters'],
          severity: 'High', severityReason: 'Hard to tap on phones', type: 'Visual',
        }) } }));
      });
    });
    await new Promise<void>((r) => model.listen(0, '127.0.0.1', () => r()));
    const modelUrl = `http://127.0.0.1:${(model.address() as AddressInfo).port}`;
    try {
      await setSite(env, { env: 'staging', handlers: ['clipboard', 'jira'] });
      await env.sw.evaluate(async ({ site, modelUrl }) => {
        await chrome.storage.sync.set({
          'handler:jira': { site, email: 'tester@example.com', tokenKind: 'classic', project: 'SHOP', issueType: '10001', labels: 'agentic-ui', perBatch: false },
          'agentic-ui:improve': { provider: 'ollama', keyProvider: 'ollama', ollamaUrl: modelUrl, model: 'test-model' },
        });
        await chrome.storage.local.set({ 'secret:handler:jira': { token: 'secret-token' } });
      }, { site: jiraApi.site, modelUrl });

      await activate(env);
      const tb = toolbar(env.page);
      await expect(tb.locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'true');
      await env.page.click('[data-testid="filter-apply"]');
      await tb.locator('textarea').fill('button too small');
      await tb.locator('[data-field="jira-send-now"]').check();
      const improve = tb.locator('[data-action="improve"]');
      await expect(improve).toHaveAttribute('title', /Sends the note and screenshot to Ollama on this computer/);
      await improve.click();

      // The draft replaces the comment box until the tester decides.
      await expect(tb.locator('.imp-title')).toHaveText('Apply filters button too narrow on mobile');
      await expect(tb.locator('.imp-sev')).toHaveValue('High');
      await expect(tb.locator('.imp-orig')).toContainText('button too small');
      expect(prompts[0]!.model).toBe('test-model');
      expect(prompts[0]!.messages[1].content).toContain("Tester's note: button too small");
      expect(prompts[0]!.messages[1].images?.length).toBe(1);
      await tb.locator('[data-action="improve-use"]').click();

      // Saved with the comment kept, and filed with the drafted title and the team's priority for High.
      await expect(tb.locator('.pin-key')).toHaveText('SHOP-142');
      const create = jiraApi.calls.find((c) => c.method === 'POST' && c.path === '/rest/api/3/issue')!;
      const fields = (JSON.parse(create.body) as { fields: Record<string, any> }).fields;
      expect(fields.summary).toBe('Apply filters button too narrow on mobile');
      expect(fields.priority).toEqual({ name: 'High' });
      expect(JSON.stringify(fields.description)).toContain('Original note: button too small');
      const [n] = await stored(env);
      expect(n!.comment).toBe('button too small');
      expect(n!.report).toMatchObject({ severity: 'High', expected: 'Full width below 640px', by: 'Ollama test-model' });
    } finally {
      await new Promise<void>((r) => model.close(() => r()));
    }
  });

  test('Improve on a note already filed rewrites its Jira issue once the tester confirms', async () => {
    env = await launch();
    jiraApi = await fakeJira();
    const model = await fakeModel();
    try {
      await setSite(env, { env: 'staging', handlers: ['clipboard', 'jira'] });
      await env.sw.evaluate(async ({ site, modelUrl }) => {
        await chrome.storage.sync.set({
          'handler:jira': { site, email: 'tester@example.com', tokenKind: 'classic', project: 'SHOP', issueType: '10001', labels: 'agentic-ui', perBatch: false },
          'agentic-ui:improve': { provider: 'ollama', keyProvider: 'ollama', ollamaUrl: modelUrl, model: 'test-model' },
        });
        await chrome.storage.local.set({ 'secret:handler:jira': { token: 'secret-token' } });
      }, { site: jiraApi.site, modelUrl: model.url });

      await activate(env);
      const tb = toolbar(env.page);
      await expect(tb.locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'true');
      await env.page.click('[data-testid="filter-apply"]');
      await tb.locator('textarea').fill('button too small');
      await tb.locator('[data-field="jira-send-now"]').check();
      await tb.locator('[data-action="save-note"]').click();
      await expect(tb.locator('.pin-key')).toHaveText('SHOP-142');
      expect(model.prompts).toHaveLength(0);

      // The filed note's card offers to improve the ticket.
      await tb.locator('.pin').first().click();
      await tb.locator('[data-action="improve"]').click();
      await expect(tb.locator('.imp-title')).toHaveText('Apply filters button too narrow on mobile');
      await expect(tb.locator('[data-action="improve-edit"]')).toHaveCount(0);
      const update = tb.locator('[data-action="improve-use"]');
      await expect(update).toHaveText('Update SHOP-142');
      await update.click();

      await expect(tb.locator('.toast')).toContainText('Updated SHOP-142 with the improved ticket.');
      const put = jiraApi.calls.find((c) => c.method === 'PUT' && c.path === '/rest/api/3/issue/SHOP-142')!;
      const fields = (JSON.parse(put.body) as { fields: Record<string, any> }).fields;
      expect(fields.summary).toBe('Apply filters button too narrow on mobile');
      expect(fields.priority).toEqual({ name: 'High' });
      expect(JSON.stringify(fields.description)).toContain('Original note: button too small');
      // Nothing filed twice, and the note keeps the fields its issue now has.
      expect(jiraApi.calls.filter((c) => c.method === 'POST' && c.path === '/rest/api/3/issue')).toHaveLength(1);
      const [n] = await stored(env);
      expect(n!.comment).toBe('button too small');
      expect(n!.report).toMatchObject({ severity: 'High', expected: 'Full width below 640px' });
      await expect(tb.locator('.imp-card.view .imp-title')).toHaveText('Apply filters button too narrow on mobile');
    } finally {
      await model.close();
    }
  });

  test('with no AI connected, Improve offers Connect AI and drafts as soon as the tester is back', async () => {
    env = await launch();
    const model = await fakeModel();
    try {
      await setSite(env, { env: 'staging', handlers: ['clipboard'] });
      await activate(env);
      const tb = toolbar(env.page);
      await expect(tb.locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'true');
      await env.page.click('[data-testid="filter-apply"]');
      await tb.locator('textarea').fill('button too small');
      // The button is there before any model is set up.
      await tb.locator('[data-action="improve"]').click();
      await expect(tb.locator('[data-improve="connect"]')).toContainText('Connect an AI and it turns this note into a clear ticket');

      const opened = env.context.waitForEvent('page');
      await tb.locator('[data-action="connect-ai"]').click();
      const options = await opened;
      await expect(options).toHaveURL(/options\.html#connect-ai$/);
      await expect(options.locator('#connect-ai')).toBeVisible();

      // Set up elsewhere (here: straight to storage), then back on the page.
      await env.sw.evaluate(async (modelUrl) => {
        await chrome.storage.sync.set({ 'agentic-ui:improve': { provider: 'ollama', keyProvider: 'ollama', ollamaUrl: modelUrl, model: 'test-model' } });
      }, model.url);
      await options.close();
      await env.page.bringToFront();
      await env.page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(tb.locator('.imp-title')).toHaveText('Apply filters button too narrow on mobile');
      expect(model.prompts[0]!.messages[1].content).toContain("Tester's note: button too small");
    } finally {
      await model.close();
    }
  });

  test('Connect AI checks the key with the provider before saving it', async () => {
    env = await launch();
    const checks: Array<{ url: string; key: string | undefined }> = [];
    await env.context.route(/^https:\/\/generativelanguage\.googleapis\.com\//, async (route) => {
      const key = route.request().headers()['x-goog-api-key'];
      checks.push({ url: route.request().url(), key });
      await route.fulfill(key === 'good-key'
        ? { status: 200, contentType: 'application/json', body: '{"models":[]}' }
        : { status: 400, contentType: 'application/json', body: '{"error":{"message":"API key not valid"}}' });
    });
    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html#connect-ai`);
    await expect(options.locator('#connect-ai .conn-state')).toContainText('Not connected yet.');
    await options.locator('[data-ai="gemini"]').check();
    await expect(options.locator('[data-action="get-key"]')).toHaveAttribute('href', 'https://aistudio.google.com/app/apikey');

    await options.locator('#connect-ai-key').fill('bad-key');
    await options.locator('#connect-ai [data-action="connect-ai"]').click();
    await expect(options.locator('[data-connect="status"]')).toContainText("Gemini didn't accept the key");
    expect(await env.sw.evaluate(async () => (await chrome.storage.local.get('secret:improve'))['secret:improve'])).toBeUndefined();

    await options.locator('#connect-ai-key').fill('good-key');
    await options.locator('#connect-ai [data-action="connect-ai"]').click();
    await expect(options.locator('[data-connect="status"]')).toContainText('Connected. Go back to your note');
    await expect(options.locator('#connect-ai .conn-state')).toContainText('Connected: Google Gemini');
    expect(checks.map((c) => c.key)).toEqual(['bad-key', 'good-key']);
    const saved = await env.sw.evaluate(async () => ({
      sync: (await chrome.storage.sync.get('agentic-ui:improve'))['agentic-ui:improve'],
      local: (await chrome.storage.local.get('secret:improve'))['secret:improve'],
    }));
    expect(saved.sync).toMatchObject({ provider: 'gemini', keyProvider: 'gemini' });
    expect(saved.local).toEqual({ apiKey: 'good-key' });
  });

  test('deleting a filed note asks, then deletes its Jira issue; a refusal keeps the note', async () => {
    env = await launch();
    jiraApi = await fakeJira();
    await setSite(env, { env: 'staging', handlers: ['clipboard', 'jira'] });
    await env.sw.evaluate(async (site) => {
      await chrome.storage.sync.set({ 'handler:jira': { site, email: 'tester@example.com', tokenKind: 'classic', project: 'SHOP', issueType: '10001', labels: 'agentic-ui', perBatch: false } });
      await chrome.storage.local.set({ 'secret:handler:jira': { token: 'secret-token' }, 'pref:jira-send-now': true });
    }, jiraApi.site);

    await activate(env);
    const tb = toolbar(env.page);
    await expect(tb.locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'true');
    for (const [sel, text] of [['[data-testid="filter-apply"]', 'Use the primary color'], ['[data-testid="filters"] h2', 'Heading should be bolder']] as const) {
      await env.page.click(sel);
      await expect(tb.locator('[data-field="jira-send-now"]')).toBeChecked();
      await tb.locator('textarea').fill(text);
      await tb.getByRole('button', { name: 'Add note' }).click();
    }
    await expect(tb.locator('.pin-key')).toHaveText(['SHOP-142', 'SHOP-143']);
    const deletes = () => jiraApi!.calls.filter((c) => c.method === 'DELETE').map((c) => c.path);

    // Jira refuses: the note stays, with the reason.
    jiraApi.state.refuseDelete = true;
    await tb.locator('.pin').first().click();
    await tb.getByRole('button', { name: 'More actions' }).click();
    await tb.getByRole('menuitem', { name: 'Delete note' }).click();
    const confirm = tb.getByRole('alertdialog', { name: 'Delete note' });
    await expect(confirm).toContainText('Also delete SHOP-142 in Jira?');
    await confirm.getByRole('button', { name: 'Delete note and SHOP-142' }).click();
    await expect(tb.locator('.toast')).toContainText("Jira didn't let you delete SHOP-142");
    await expect(tb.locator('.toast')).toContainText('The note was kept.');
    expect((await stored(env)).length).toBe(2);

    // Allowed: the issue and the note go.
    jiraApi.state.refuseDelete = false;
    await confirm.getByRole('button', { name: 'Delete note and SHOP-142' }).click();
    await expect(tb.locator('.toast')).toContainText('Deleted SHOP-142 in Jira.');
    await expect.poll(async () => (await stored(env)).map((n) => n.extensions?.jira?.key)).toEqual(['SHOP-143']);
    expect(deletes()).toEqual(['/rest/api/3/issue/SHOP-142', '/rest/api/3/issue/SHOP-142']);

    // From the side panel, "Keep issue" deletes only the note.
    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    await panel.getByRole('button', { name: 'Delete note' }).click();
    const panelConfirm = panel.getByRole('alertdialog', { name: 'Delete note' });
    await expect(panelConfirm).toContainText('Also delete SHOP-143 in Jira?');
    await panelConfirm.getByRole('button', { name: 'Keep issue' }).click();
    await expect(panel.getByText('Deleted the note. SHOP-143 stays in Jira.')).toBeVisible();
    await expect.poll(async () => (await stored(env)).length).toBe(0);
    expect(deletes()).toHaveLength(2);
  });

  test('without Jira set up, notes show no Jira fields', async () => {
    env = await launch();
    await setSite(env, { env: 'staging', handlers: ['clipboard', 'jira'] });
    await activate(env);
    const tb = toolbar(env.page);
    await expect(tb.locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'true');
    await env.page.click('[data-testid="filter-apply"]');
    await expect(tb.locator('textarea')).toBeVisible();
    await env.page.waitForTimeout(500);
    await expect(tb.locator('[data-field="jira-send-now"]')).toHaveCount(0);
    await expect(tb.locator('[data-field="jira-assignee"]')).toHaveCount(0);
  });

  test('a site can use its own Jira connection instead of the default one, with its token kept on this computer', async () => {
    env = await launch();
    jiraApi = await fakeJira();
    await setSite(env, { env: 'staging', destination: 'jira' });
    // The default connection's account is wrong for this Jira: only the site's own one works.
    await env.sw.evaluate(async (site) => {
      await chrome.storage.sync.set({ 'handler:jira': { site, email: 'someone-else@example.com', tokenKind: 'classic', project: 'SHOP', issueType: '10001', labels: 'agentic-ui', perBatch: false } });
      await chrome.storage.local.set({ 'secret:handler:jira': { token: 'wrong-token' } });
    }, jiraApi.site);

    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html#sites/${encodeURIComponent(APP)}/destination`);
    const form = options.locator(`[data-origin="${APP}"]`);
    await expect(form.locator('[data-destination="jira"]')).toBeChecked();
    await expect(form.locator('[data-mode="jira-default"]')).toBeChecked();
    // The default connection keeps this site's project override.
    await expect(form.locator('[data-connector="jira"][data-key="project"]')).toBeVisible();
    await form.locator('[data-mode="jira-own"]').check();
    const own = form.locator('[aria-label="Jira connection"] form');
    // Filled in from the default connection.
    await expect(own.getByLabel('Jira site')).toHaveValue(jiraApi.site);
    await expect(own.getByLabel('Email')).toHaveValue('someone-else@example.com');
    await own.getByLabel('Email').fill('tester@example.com');
    await own.getByLabel('API token').fill('secret-token');
    await own.getByLabel('Labels').fill('site-only');
    await own.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(own.getByText('Connected as Tess Tester.')).toBeVisible();
    await options.getByRole('button', { name: 'Save changes' }).click();
    await expect(options.locator(`[data-site-row="${APP}"]`).getByText('Own Jira connection')).toBeVisible();
    const saved = await env.sw.evaluate(async (k) => ({ sync: (await chrome.storage.sync.get(k))[k], secret: await chrome.storage.local.get(`secret:${k}:handler:jira`) }), `site:${APP}`);
    expect(saved.sync).toMatchObject({ destination: 'jira', ownConfig: ['jira'], connectors: { jira: { email: 'tester@example.com', labels: 'site-only', project: 'SHOP' } } });
    expect(JSON.stringify(saved.sync)).not.toContain('secret-token');
    expect(saved.secret[`secret:site:${APP}:handler:jira`]).toEqual({ token: 'secret-token' });

    // Sent with the site's own connection.
    await activate(env);
    await addNote(env.page, '[data-testid="filter-apply"]', 'Own connection');
    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    await panel.getByRole('button', { name: 'Send to Jira (1)' }).click();
    await expect(panel.getByText('Filed 1 Jira issue: SHOP-142.')).toBeVisible();
    const created = jiraApi.calls.find((c) => c.method === 'POST' && c.path === '/rest/api/3/issue')!;
    expect((JSON.parse(created.body) as { fields: { labels: string[] } }).fields.labels).toEqual(['site-only', 'staging']);

    // Back to the default connection: only the project override stays, and the token is removed.
    await options.goto(`chrome-extension://${env.id}/options.html#sites/${encodeURIComponent(APP)}/destination`);
    await form.locator('[data-mode="jira-default"]').check();
    await options.getByRole('button', { name: 'Save changes' }).click();
    await expect(options.locator(`[data-site-row="${APP}"]`)).toBeVisible();
    const after = await env.sw.evaluate(async (k) => ({ sync: (await chrome.storage.sync.get(k))[k], secret: await chrome.storage.local.get(`secret:${k}:handler:jira`) }), `site:${APP}`);
    expect(after.sync).toEqual({ env: 'staging', destination: 'jira', connectors: { jira: { project: 'SHOP' } } });
    expect(after.secret).toEqual({});
  });

  test('a site can use its own Jira project, and the old setting moves to the new shape', async () => {
    env = await launch();
    await setSite(env, { env: 'staging', handlers: ['jira'], jiraProject: 'OLD' });
    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html#sites`);
    await options.getByRole('button', { name: `Edit ${APP}` }).click();
    await options.getByRole('tab', { name: 'Where notes go' }).click();
    // The override comes from the Jira connector's site schema.
    const project = options.locator(`[data-origin="${APP}"] [data-connector="jira"][data-key="project"]`);
    await expect(project).toHaveValue('OLD');
    await project.fill('WEB');
    await options.getByRole('button', { name: 'Save changes' }).click();
    await expect.poll(async () => (await env.sw.evaluate((k) => chrome.storage.sync.get(k), `site:${APP}`))[`site:${APP}`])
      .toEqual({ env: 'staging', destination: 'jira', agent: false, connectors: { jira: { project: 'WEB' } } });
  });

  test('a site picks one destination from those connected, and the coding agent separately', async () => {
    env = await launch();
    await setSite(env, { env: 'staging' });
    await env.sw.evaluate(async () => {
      await chrome.storage.sync.set({ 'handler:jira': { site: 'https://acme.atlassian.net', email: 'lead@example.com', project: 'SHOP', issueType: '1' } });
      await chrome.storage.local.set({ 'secret:handler:jira': { token: 't' } });
    });
    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html#sites`);
    // Only Jira is connected, so a site with no pick sends there.
    await expect(options.locator(`[data-site-row="${APP}"]`).getByText('Jira')).toBeVisible();
    await options.getByRole('button', { name: `Edit ${APP}` }).click();
    const form = options.locator(`[data-origin="${APP}"]`);
    // A page for the site: a breadcrumb back to Sites, and a tab per part of its settings.
    await expect(options.getByRole('navigation', { name: 'Breadcrumb' })).toHaveText(`Sites${APP}`);
    expect(options.url()).toContain(`#sites/${encodeURIComponent(APP)}/site`);
    await options.getByRole('tab', { name: 'Where notes go' }).click();
    await expect(options).toHaveURL(/\/destination$/);
    await expect(form.locator('[data-destination="jira"]')).toBeChecked();
    await expect(form.locator('[data-conn="slack"]')).toContainText('not connected');
    await form.locator('[data-conn="slack"] .conn-head label').click();
    // Picked: its setting for this site shows.
    await expect(form.locator('[data-connector="slack"]')).toBeVisible();
    // Tabs keep what was changed on the others until Save.
    await options.getByRole('tab', { name: 'Where notes go' }).press('ArrowLeft');
    await expect(options.getByRole('tab', { name: 'Site', exact: true })).toHaveAttribute('aria-selected', 'true');
    await options.getByRole('tab', { name: 'Coding agent' }).click();
    await expect(form.locator('[data-handler="mcp"]')).toBeChecked();
    await form.locator('[data-conn="mcp"] .conn-head label').click();
    await options.getByRole('button', { name: 'Save changes' }).click();
    await expect.poll(async () => (await env.sw.evaluate((k) => chrome.storage.sync.get(k), `site:${APP}`))[`site:${APP}`])
      .toEqual({ env: 'staging', destination: 'slack', agent: false });
    // Saved: back to the list.
    await expect(options.locator(`[data-site-row="${APP}"]`)).toBeVisible();
    expect(options.url()).toMatch(/#sites$/);

    // On the page: Copy and the one destination, no agent and no Export.
    await activate(env);
    const tb = toolbar(env.page);
    await addNote(env.page, '[data-testid="filter-apply"]', 'One place');
    await expect(tb.locator('[data-handler="slack"]')).toBeVisible();
    await expect(tb.locator('[data-handler="clipboard"]')).toBeVisible();
    for (const name of ['mcp', 'jira', 'export']) await expect(tb.locator(`[data-handler="${name}"]`)).toHaveCount(0);
  });

  test('Linked sites: groups the same app on several sites with their app paths, and takes over links set the old way', async () => {
    env = await launch();
    // A link set the old way, on the site: moved into a group when the page opens.
    await env.sw.evaluate(async (app) => {
      await chrome.storage.sync.set({
        [`site:${app}`]: { env: 'dev', destination: null, agent: false },
        'site:https://you.github.io': { env: 'staging', destination: null, agent: false, teamFrom: ['https://pr.example.com'], basePath: '/agentic-ui' },
      });
    }, APP);
    const links = () => env.sw.evaluate(async () => (await chrome.storage.sync.get('agentic-ui:links'))['agentic-ui:links'] as Array<Record<string, unknown>>);
    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html#links`);
    const groups = options.locator('.link-group');
    await expect(groups).toHaveCount(1);
    await expect.poll(async () => (await links()).map(({ sites, paths }) => ({ sites, paths })))
      .toEqual([{ sites: ['https://you.github.io', 'https://pr.example.com'], paths: { 'https://you.github.io': '/agentic-ui' } }]);
    expect((await env.sw.evaluate(() => chrome.storage.sync.get('site:https://you.github.io')))['site:https://you.github.io'])
      .toEqual({ env: 'staging', destination: null, agent: false });
    await expect(groups.first().getByRole('textbox', { name: 'App path' }).first()).toHaveValue('/agentic-ui');

    // A new group: localhost at the root and staging under /my-app (a pasted page keeps only its site).
    await options.getByRole('button', { name: '+ Link sites' }).click();
    const card = groups.nth(1);
    await card.getByRole('textbox', { name: 'App name' }).fill('Score Fit');
    // Each address suggests the sites already set up.
    const sites = card.getByRole('combobox', { name: 'Site address' });
    await sites.nth(0).fill(APP);
    await card.getByRole('button', { name: 'Save' }).click();
    await expect(card.getByText('Add at least two sites to link.')).toBeVisible();
    await sites.nth(1).fill('not a url');
    await card.getByRole('button', { name: 'Save' }).click();
    await expect(card.getByText('"not a url" isn\'t an http or https address.')).toBeVisible();
    await sites.nth(1).fill('https://pr.example.com');
    await card.getByRole('button', { name: 'Save' }).click();
    await expect(card.getByText('https://pr.example.com is already linked in another group. Remove it there first.')).toBeVisible();
    await sites.nth(1).fill('https://staging.score-fit.com/dashboard');
    await card.getByRole('textbox', { name: 'App path' }).nth(1).fill('my-app/');
    await card.getByRole('button', { name: '+ Add another site' }).click();
    await expect(sites).toHaveCount(3);
    await card.getByRole('button', { name: 'Save' }).click();
    await expect.poll(async () => (await links()).map(({ name, sites, paths }) => ({ name, sites, paths })).at(-1))
      .toEqual({ name: 'Score Fit', sites: [APP, 'https://staging.score-fit.com'], paths: { 'https://staging.score-fit.com': '/my-app' } });

    // The site's row and its form say what it's linked with.
    await options.goto(`chrome-extension://${env.id}/options.html#sites`);
    await expect(options.locator(`[data-site-row="${APP}"]`).getByText('Linked with staging.score-fit.com')).toBeVisible();
    await options.getByRole('button', { name: `Edit ${APP}` }).click();
    await options.getByRole('tab', { name: 'Linked sites' }).click();
    await expect(options.locator('[data-site-field="linked"]')).toContainText('Linked with https://staging.score-fit.com.');
    await options.locator('[data-site-field="linked"]').getByRole('link', { name: 'Linked sites' }).click();
    await expect(options.getByRole('heading', { name: 'Linked sites' })).toBeVisible();

    // Unlink asks first, then removes only the group.
    await groups.nth(1).getByRole('button', { name: 'Unlink' }).click();
    await options.getByRole('dialog').getByRole('button', { name: 'Unlink' }).click();
    await expect(groups).toHaveCount(1);
    await expect.poll(async () => (await links()).length).toBe(1);
  });

  test("teammates' open issues for this page show as read-only pins", async () => {
    env = await launch();
    jiraApi = await fakeJira();
    await setSite(env, { env: 'staging', handlers: ['clipboard', 'jira'] });
    const config = { site: jiraApi.site, email: 'tester@example.com', tokenKind: 'classic', project: 'SHOP', issueType: '10001', labels: 'agentic-ui', perBatch: false };
    await env.sw.evaluate(async ([c, app]) => {
      await chrome.storage.sync.set({ 'handler:jira': c });
      await chrome.storage.local.set({ 'secret:handler:jira': { token: 'secret-token' } });
      // The user's own note, also filed (SHOP-160 below): shown once, as theirs.
      await chrome.storage.local.set({ [`agentic-ui:${app}:annotations`]: [{
        schemaVersion: 1, id: 'mine', createdAt: new Date().toISOString(), comment: 'Mine', status: 'draft',
        page: { url: `${app}/`, title: 'Fixture', viewport: { width: 1280, height: 720, dpr: 1 }, colorScheme: 'light' },
        target: { kind: 'element', elements: [{ selector: '[data-testid="title"]', tag: 'h1', rect: { x: 0, y: 0, width: 1, height: 1 }, anchors: { testId: 'title', text: 'Orders' } }] },
      }] });
    }, [config, APP] as const);
    const note = (id: string, url: string, selector: string, testId: string, text: string) => ({
      schemaVersion: 1, id, createdAt: '2026-11-13T10:00:00.000Z', comment: `Comment ${id}`, status: 'draft',
      page: { url, title: 'Fixture', viewport: { width: 1280, height: 720, dpr: 1 }, colorScheme: 'light' },
      target: { kind: 'element', elements: [{ selector, tag: 'button', rect: { x: 0, y: 0, width: 1, height: 1 }, anchors: { testId, text } }] },
    });
    const issue = (key: string, notes: unknown[], status = 'In Progress') => ({
      key, fields: { status: { name: status, statusCategory: { key: 'indeterminate' } }, assignee: { displayName: 'Ada Lovelace' }, reporter: { displayName: 'Sam Rivera' } },
      properties: { 'agentic-ui': { v: 1, notes } },
    });
    jiraApi.state.teamIssues = [
      issue('SHOP-142', [note('team-1', `${APP}/`, '[data-testid="filter-apply"]', 'filter-apply', 'Apply filters')]),
      issue('SHOP-150', [note('team-2', `${APP}/other-page`, '[data-testid="filter-apply"]', 'filter-apply', 'Apply filters')]), // another page
      issue('SHOP-155', [note('team-3', 'https://elsewhere.example.com/', '[data-testid="filter-apply"]', 'filter-apply', 'Apply filters')]), // another site
      issue('SHOP-160', [{ ...note('mine', `${APP}/`, '[data-testid="title"]', 'title', 'Orders') }]),
    ];

    await activate(env);
    const tb = toolbar(env.page);
    const team = tb.locator('.pin.team');
    await expect(team).toHaveCount(1);
    await expect(team).toHaveText('142');
    // Picked by a teammate: blue, with their initials in the pin.
    await expect(team).toHaveClass(/\btaken\b/);
    await expect(team).toHaveAttribute('data-who', 'AL');
    await expect(tb.locator('.pin:not(.team)')).toHaveCount(1); // the user's own note, once
    // The search asked for this project's open issues with the extension's label.
    const search = jiraApi.calls.find((c) => c.path === '/rest/api/3/search/jql')!;
    expect(JSON.parse(search.body).jql).toBe('project = "SHOP" AND labels = "agentic-ui" AND statusCategory != Done AND (assignee is EMPTY OR assignee = currentUser() OR reporter = currentUser()) ORDER BY created DESC');

    await team.click();
    const card = tb.locator('.popover');
    await expect(card.getByText('Comment team-1')).toBeVisible();
    await expect(card.getByText('In Progress')).toBeVisible();
    await expect(card.getByText('Assignee: Ada Lovelace')).toBeVisible();
    await expect(card.getByText('Reported by Sam Rivera')).toBeVisible();
    await expect(card.getByRole('link', { name: 'Open SHOP-142' })).toHaveAttribute('href', `${jiraApi.site}/browse/SHOP-142`);
    await expect(card.locator('textarea')).toHaveCount(0); // read-only

    // "Show on /" for the user's own filed note (SHOP-160) opens their own note, not an error.
    await card.getByRole('button', { name: 'Close' }).click();
    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    await panel.getByRole('tab', { name: 'Team' }).click();
    await panel.locator('.team-note[data-key="SHOP-160"]').getByRole('button', { name: 'Show on /' }).click();
    await expect(tb.locator('.popover textarea')).toHaveValue('Mine');
    await expect(tb.getByText(/isn't open for you/)).toHaveCount(0);
    await panel.close();
    await env.page.keyboard.press('Escape');

    // Turned off in settings: no team pins.
    await env.sw.evaluate(async (c) => { await chrome.storage.sync.set({ 'handler:jira': { ...c, showTeam: false } }); }, config);
    await env.page.reload();
    await env.page.waitForSelector('[data-testid="filter-apply"]');
    await activate(env);
    await expect(toolbar(env.page).locator('.pin:not(.team)')).toHaveCount(1);
    await env.page.waitForTimeout(800);
    await expect(toolbar(env.page).locator('.pin.team')).toHaveCount(0);
  });

  test("a teammate picks a free note from its pin, a note someone took meanwhile can't be picked, and Release works from the side panel", async () => {
    env = await launch();
    jiraApi = await fakeJira();
    await setSite(env, { env: 'staging', handlers: ['clipboard', 'jira'] });
    const config = { site: jiraApi.site, email: 'tester@example.com', tokenKind: 'classic', project: 'SHOP', issueType: '10001', labels: 'agentic-ui', perBatch: false };
    await env.sw.evaluate(async (c) => {
      await chrome.storage.sync.set({ 'handler:jira': c });
      await chrome.storage.local.set({ 'secret:handler:jira': { token: 'secret-token' } });
    }, config);
    const note = (id: string, testId: string, text: string) => ({
      schemaVersion: 1, id, createdAt: '2026-11-13T10:00:00.000Z', comment: `Comment ${id}`, status: 'draft',
      page: { url: `${APP}/`, title: 'Fixture', viewport: { width: 1280, height: 720, dpr: 1 }, colorScheme: 'light' },
      target: { kind: 'element', elements: [{ selector: `[data-testid="${testId}"]`, tag: 'button', rect: { x: 0, y: 0, width: 1, height: 1 }, anchors: { testId, text } }] },
    });
    jiraApi.live.set('SHOP-170', { status: 'To Do', assignee: null, notes: [note('free-1', 'filter-apply', 'Apply filters')], history: [] });
    jiraApi.live.set('SHOP-171', { status: 'To Do', assignee: null, notes: [note('free-2', 'title', 'Orders')], history: [] });

    await activate(env);
    const tb = toolbar(env.page);
    await expect(tb.locator('.pin.team')).toHaveCount(2);
    const pin170 = tb.locator('.pin.team', { hasText: '170' });
    await pin170.click();
    const card = tb.locator('.popover');
    await expect(card.getByText('Nobody has picked it yet')).toBeVisible();
    await card.getByRole('button', { name: 'Pick' }).click();
    await expect(tb.getByText('You picked SHOP-170.')).toBeVisible();
    await expect(card.getByText('Picked by you')).toBeVisible();
    await expect(card.getByRole('button', { name: 'Release' })).toHaveCount(0);
    await card.getByRole('button', { name: 'More actions' }).click();
    await expect(card.getByRole('menuitem', { name: 'Release' })).toBeVisible();
    await env.page.keyboard.press('Escape');
    await expect(pin170).toHaveClass(/mine/);
    // Picking only assigns it: the status changes when it's sent to fix.
    expect(jiraApi.live.get('SHOP-170')).toMatchObject({ status: 'To Do', assignee: { accountId: 'acc-tess' } });
    await card.getByRole('button', { name: 'Close' }).click();

    // Ada picks SHOP-171 after this page loaded: Pick checks Jira first and leaves it with her.
    jiraApi.live.get('SHOP-171')!.assignee = { accountId: 'acc-ada', displayName: 'Ada Lovelace' };
    await tb.locator('.pin.team', { hasText: '171' }).click();
    await card.getByRole('button', { name: 'Pick' }).click();
    await expect(tb.getByText('Ada Lovelace already picked SHOP-171.')).toBeVisible();
    expect(jiraApi.live.get('SHOP-171')!.assignee?.accountId).toBe('acc-ada');
    // Now hers: only she and the reporter see it.
    await expect(tb.locator('.pin.team')).toHaveCount(1);

    // The side panel's Team tab lists what's open for the site; Release gives SHOP-170 back.
    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    await panel.getByRole('tab', { name: 'Team' }).click();
    const row = panel.locator('.team-note[data-key="SHOP-170"]');
    await expect(row.getByText('Picked by you')).toBeVisible();
    await expect(panel.locator('.team-note')).toHaveCount(1);
    await row.getByRole('button', { name: 'Release' }).click();
    await expect(panel.getByText('You released SHOP-170. Anyone on the team can pick it now.')).toBeVisible();
    await expect(row.getByText('Free to pick')).toBeVisible();
    expect(jiraApi.live.get('SHOP-170')).toMatchObject({ status: 'To Do', assignee: null });

    // "Show on /" from the side panel: the page loads with the extension on and the note's card open.
    await env.page.goto(`${APP}/other-page`);
    await env.page.waitForSelector('[data-testid="filter-apply"]');
    const opened = env.context.waitForEvent('page');
    await row.getByRole('button', { name: 'Show on /' }).click();
    const shown = await opened;
    await shown.waitForSelector('[data-testid="filter-apply"]');
    const shownCard = toolbar(shown).locator('.popover');
    await expect(shownCard.getByText('Comment free-1')).toBeVisible();
    await expect(shownCard.getByRole('button', { name: 'Pick' })).toBeVisible();
    await expect(toolbar(shown).locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'false');
    // Asked again with that tab still open: it comes forward with the card, without loading again.
    await shownCard.getByRole('button', { name: 'Close' }).click();
    await shown.evaluate(() => { (window as unknown as { __marker: boolean }).__marker = true; });
    await row.getByRole('button', { name: 'Show on /' }).click();
    await expect(shownCard.getByText('Comment free-1')).toBeVisible();
    expect(await shown.evaluate(() => (window as unknown as { __marker?: boolean }).__marker)).toBe(true);
  });

  test("the note menu changes a ticket's status, and adds or removes a filed note's screenshots on its issue too", async () => {
    env = await launch();
    jiraApi = await fakeJira();
    await setSite(env, { env: 'staging', handlers: ['clipboard', 'jira'] });
    const config = { site: jiraApi.site, email: 'tester@example.com', tokenKind: 'classic', project: 'SHOP', issueType: '10001', labels: 'agentic-ui', perBatch: false };
    await env.sw.evaluate(async (c) => {
      await chrome.storage.sync.set({ 'handler:jira': c });
      await chrome.storage.local.set({ 'secret:handler:jira': { token: 'secret-token' } });
    }, config);
    const note = (id: string, testId: string, text: string) => ({
      schemaVersion: 1, id, createdAt: '2026-12-01T10:00:00.000Z', comment: `Comment ${id}`, status: 'draft',
      page: { url: `${APP}/`, title: 'Fixture', viewport: { width: 1280, height: 720, dpr: 1 }, colorScheme: 'light' },
      target: { kind: 'element', elements: [{ selector: `[data-testid="${testId}"]`, tag: 'button', rect: { x: 0, y: 0, width: 1, height: 1 }, anchors: { testId, text } }] },
    });
    const TESS = { accountId: 'acc-tess', displayName: 'Tess Tester' };
    const ADA = { accountId: 'acc-ada', displayName: 'Ada Lovelace' };
    const OLD = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const url205 = `${jiraApi.site}/browse/SHOP-205`;
    const own = {
      ...note('menu-own', 'badge', 'Paid'), sentTo: ['jira'], screenshot: { dataUrl: OLD, rect: { x: 0, y: 0, width: 1, height: 1 } },
      moreScreenshots: [1, 2, 3].map(() => ({ dataUrl: OLD, rect: { x: 0, y: 0, width: 1, height: 1 } })),
      extensions: { jira: { key: 'SHOP-205', url: url205, attachments: 'done' }, links: { jira: url205 } },
    };
    jiraApi.live.set('SHOP-205', { status: 'In Progress', assignee: TESS, reporter: TESS, notes: [own], history: [], attachments: [{ id: '1', filename: 'screenshot.png' }, { id: '2', filename: 'annotation.json' }] });
    jiraApi.live.set('SHOP-206', { status: 'To Do', assignee: null, reporter: ADA, notes: [note('team-1', 'title', 'Orders')], history: [] });
    const key = `agentic-ui:${APP}:annotations`;
    await env.sw.evaluate(async ([k, list]) => { await chrome.storage.local.set({ [k]: list }); }, [key, [own]] as const);
    const stored = () => env.sw.evaluate(async (k) => ((await chrome.storage.local.get(k))[k] as Array<{ screenshot?: { dataUrl: string }; moreScreenshots?: Array<{ dataUrl: string }> }>)[0]!, key);

    await activate(env);
    const tb = toolbar(env.page);
    const card = tb.locator('.popover');

    // A teammate's ticket: Change status lists where it can go from To Do.
    await tb.locator('.pin.team', { hasText: '206' }).click();
    await card.getByRole('button', { name: 'More actions' }).click();
    await card.getByRole('menuitem', { name: 'Change status of SHOP-206' }).click();
    await expect(card.locator('.note-menu')).toContainText('Now: To Do');
    await expect(card.getByRole('menuitem')).toHaveText(['Status of SHOP-206', 'In Progress', 'In Review', 'Done']);
    await card.getByRole('menuitem', { name: 'In Review' }).click();
    await expect(tb.getByText('SHOP-206 is In Review now.')).toBeVisible();
    expect(jiraApi.live.get('SHOP-206')!.status).toBe('In Review');
    await expect(card.locator('.note-menu')).toHaveCount(0);
    await card.getByRole('button', { name: 'Close' }).click();

    // The user's own note filed as SHOP-205, with 4 screenshots: New screenshot adds the 5th, here and on the issue.
    await tb.locator('.pin:not(.team)').click();
    await expect(card.locator('.shot-more .shot-view')).toHaveCount(3);
    await card.getByRole('button', { name: 'More actions' }).click();
    await expect(card.locator('.note-menu')).toContainText('SHOP-205 gets the change too.');
    await card.getByRole('menuitem', { name: 'New screenshot (5 of 5)' }).click();
    await expect(tb.getByText('Added a screenshot here and to SHOP-205.')).toBeVisible();
    expect(jiraApi.live.get('SHOP-205')!.attachments!.map((x) => x.filename)).toEqual(['annotation.json', 'screenshot.png', 'screenshot-2.png', 'screenshot-3.png', 'screenshot-4.png', 'screenshot-5.webp']);
    const five = await stored();
    expect(five.screenshot!.dataUrl).toBe(OLD);
    expect(five.moreScreenshots!.map((x) => x.dataUrl.slice(0, 15))).toEqual(['data:image/png;', 'data:image/png;', 'data:image/png;', 'data:image/webp']);
    await expect(card.locator('.shot-more .shot-view')).toHaveCount(4);
    // Five is the most: the item says so and does nothing.
    await card.getByRole('button', { name: 'More actions' }).click();
    await expect(card.getByRole('menuitem', { name: 'New screenshot (5 max)' })).toBeDisabled();
    await env.page.keyboard.press('Escape');

    // Remove: gone from the note and the issue. Escape first closes only the menu.
    await card.getByRole('button', { name: 'More actions' }).click();
    await env.page.keyboard.press('Escape');
    await expect(card.locator('.note-menu')).toHaveCount(0);
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'More actions' }).click();
    await card.getByRole('menuitem', { name: 'Remove 5 screenshots' }).click();
    await expect(tb.getByText('Removed 5 screenshots here and from SHOP-205.')).toBeVisible();
    expect(jiraApi.live.get('SHOP-205')!.attachments!.map((x) => x.filename)).toEqual(['annotation.json']);
    expect((await stored()).screenshot).toBeUndefined();
    expect((await stored()).moreScreenshots).toBeUndefined();
    await expect(card.locator('.shot')).toHaveCount(0);

    // Tess filed SHOP-205 and fixes it too: the check beside ⋯ marks it deployed (half filled), then resolved.
    const check = card.locator('[data-action="quick-check"]');
    await expect(check).toHaveAttribute('data-fill', 'empty');
    await card.getByRole('button', { name: /^Mark deployed/ }).click();
    await expect(tb.getByText('SHOP-205 is In Review now: its reporter can check the fix.')).toBeVisible();
    await expect(check).toHaveAttribute('data-fill', 'half');
    await card.getByRole('button', { name: /^Mark resolved/ }).click();
    await expect(tb.getByText('SHOP-205 is Done.')).toBeVisible();
    expect(jiraApi.live.get('SHOP-205')!.status).toBe('Done');

    // A click anywhere on the page closes the card; one with an unsaved edit stays open.
    await env.page.mouse.click(5, 400);
    await expect(card).toBeHidden();
    await tb.locator('.pin.team', { hasText: '206' }).click();
    await expect(card).toBeVisible();
    await env.page.mouse.click(5, 400);
    await expect(card).toBeHidden();
    await expect(tb.locator('.pin.team', { hasText: '206' })).toBeVisible();
    await env.page.locator('[data-testid="title"]').click();
    await card.locator('textarea').fill('Half-written note');
    await env.page.mouse.click(5, 400);
    await expect(card).toBeVisible();
    await expect(card.locator('textarea')).toHaveValue('Half-written note');
  });

  test('the developer marks fixes deployed in bulk; the reporter checks one as not fixed with a reason and resolves another', async () => {
    env = await launch();
    jiraApi = await fakeJira();
    await setSite(env, { env: 'staging', handlers: ['clipboard', 'jira'] });
    const config = { site: jiraApi.site, email: 'tester@example.com', tokenKind: 'classic', project: 'SHOP', issueType: '10001', labels: 'agentic-ui', perBatch: false };
    await env.sw.evaluate(async (c) => {
      await chrome.storage.sync.set({ 'handler:jira': c });
      await chrome.storage.local.set({ 'secret:handler:jira': { token: 'secret-token' } });
    }, config);
    const note = (id: string, pagePath: string, testId: string, text: string) => ({
      schemaVersion: 1, id, createdAt: '2026-12-01T10:00:00.000Z', comment: `Comment ${id}`, status: 'draft',
      page: { url: `${APP}${pagePath}`, title: 'Fixture', viewport: { width: 1280, height: 720, dpr: 1 }, colorScheme: 'light' },
      target: { kind: 'element', elements: [{ selector: `[data-testid="${testId}"]`, tag: 'button', rect: { x: 0, y: 0, width: 1, height: 1 }, anchors: { testId, text } }] },
    });
    const TESS = { accountId: 'acc-tess', displayName: 'Tess Tester' };
    const ADA = { accountId: 'acc-ada', displayName: 'Ada Lovelace' };
    // Tess's own work: one sent to fix (In Progress), one only picked (To Do). On another page, so no pins here.
    jiraApi.live.set('SHOP-200', { status: 'In Progress', assignee: TESS, reporter: ADA, notes: [note('dev-1', '/other-page', 'title', 'Orders')], history: [] });
    jiraApi.live.set('SHOP-201', { status: 'To Do', assignee: TESS, reporter: ADA, notes: [note('dev-2', '/other-page', 'title', 'Orders')], history: [] });
    // Tess reported these; Ada fixed and deployed them.
    jiraApi.live.set('SHOP-202', { status: 'In Review', assignee: ADA, reporter: TESS, notes: [note('rep-1', '/', 'title', 'Orders')], history: [] });
    jiraApi.live.set('SHOP-203', { status: 'In Review', assignee: ADA, reporter: TESS, notes: [note('rep-2', '/', 'filter-apply', 'Apply filters')], history: [] });
    // One Tess filed from this browser: her own numbered pin, not a team pin, gets the same buttons.
    const own = { ...note('rep-own', '/', 'badge', 'Paid'), status: 'draft', sentTo: [], extensions: { links: { jira: `${jiraApi.site}/browse/SHOP-204` } } };
    jiraApi.live.set('SHOP-204', { status: 'In Review', assignee: ADA, reporter: TESS, notes: [own], history: [] });
    await env.sw.evaluate(async ([k, list]) => { await chrome.storage.local.set({ [k]: list }); }, [`agentic-ui:${APP}:annotations`, [own]] as const);

    await activate(env);
    const tb = toolbar(env.page);
    const ownPin = tb.locator('.pin:not(.team).review.check');
    await expect(ownPin).toHaveCount(1);
    await ownPin.click();
    await expect(tb.locator('.popover').getByText('SHOP-204 is deployed: check the fix here, then say if it\'s fixed from the ⋯ menu.')).toBeVisible();
    await tb.locator('.popover').getByRole('button', { name: 'More actions' }).click();
    await expect(tb.locator('.popover').getByRole('menuitem').first()).toHaveText('Fixed');
    await tb.locator('.popover').getByRole('menuitem', { name: 'Fixed', exact: true }).click();
    await expect(tb.getByText('SHOP-204 is Done.')).toBeVisible();
    await expect(ownPin).toHaveCount(0);
    await env.page.keyboard.press('Escape');
    const pin202 = tb.locator('.pin.team', { hasText: '202' });
    await expect(pin202).toHaveClass(/review/);
    await expect(pin202).toHaveClass(/check/);

    // Not fixed: the card asks why, and the reason goes on the issue; Ada keeps it.
    await pin202.click();
    const card = tb.locator('.popover');
    await expect(card.getByText('SHOP-202 is deployed: check the fix here, then say if it\'s fixed from the ⋯ menu.')).toBeVisible();
    await card.getByRole('button', { name: 'More actions' }).click();
    await card.getByRole('menuitem', { name: 'Not fixed…' }).click();
    await expect(card.locator('.note-menu')).toHaveCount(0);
    await card.getByRole('button', { name: 'Send back' }).click();
    await expect(card.locator('textarea.team-reason')).toBeFocused(); // no reason, nothing sent
    await card.locator('textarea.team-reason').fill('Still cut off at 375px');
    // A screenshot of the page now goes with the reason, unless unticked.
    await expect(card.getByRole('checkbox', { name: 'Add a screenshot of the page now' })).toBeChecked();
    await card.getByRole('button', { name: 'Send back' }).click();
    await expect(tb.getByText('SHOP-202 is back in In Progress, with your reason and a screenshot as a comment.')).toBeVisible();
    expect(jiraApi.live.get('SHOP-202')).toMatchObject({ status: 'In Progress', assignee: { accountId: 'acc-ada' } });
    const shot = jiraApi.live.get('SHOP-202')!.attachments!.map((x) => x.filename);
    expect(shot).toEqual([expect.stringMatching(/^not-fixed-\d{4}-\d{2}-\d{2}-\d{4}\.webp$/)]);
    expect(jiraApi.live.get('SHOP-202')!.comments!.join()).toContain('Not fixed: Still cut off at 375px');
    expect(jiraApi.live.get('SHOP-202')!.comments!.join()).toContain(`Screenshot of the page now: ${shot[0]} (attached).`);
    await expect(pin202).not.toHaveClass(/review/);
    await card.getByRole('button', { name: 'Close' }).click();

    // Fixed: it closes, and its pin goes.
    await tb.locator('.pin.team', { hasText: '203' }).click();
    await card.getByRole('button', { name: 'More actions' }).click();
    await card.getByRole('menuitem', { name: 'Fixed', exact: true }).click();
    await expect(tb.getByText('SHOP-203 is Done.')).toBeVisible();
    await expect(tb.locator('.pin.team', { hasText: '203' })).toHaveCount(0);

    // Deployed: the side panel lists Tess's open work, the one sent to fix ticked, and moves the ticked ones to review.
    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    await panel.getByRole('tab', { name: 'Team' }).click();
    const box = panel.locator('[data-section="deploy"]');
    await expect(box.locator('input[data-key="SHOP-200"]')).toBeChecked();
    await expect(box.locator('input[data-key="SHOP-201"]')).not.toBeChecked();
    await box.getByRole('button', { name: 'Move 1 to review' }).click();
    await expect(panel.getByText('Moved SHOP-200 to review: the reporters can check the fixes.')).toBeVisible();
    expect(jiraApi.live.get('SHOP-200')!.status).toBe('In Review');
    expect(jiraApi.live.get('SHOP-201')!.status).toBe('To Do');
    // In review now: out of the box, and no Release.
    await expect(box.locator('input[data-key="SHOP-200"]')).toHaveCount(0);
    const row = panel.locator('.team-note[data-key="SHOP-200"]');
    await expect(row.getByText('Deployed, in review')).toBeVisible();
    await expect(row.getByRole('button', { name: 'Release' })).toHaveCount(0);
  });

  test("a developer's localhost shows the testers' staging tickets on the same paths, and picks one with staging's settings", async () => {
    env = await launch();
    jiraApi = await fakeJira();
    const STAGING = 'https://staging.example.com';
    // Localhost has no Jira button; the project is set only on the staging site.
    await setSite(env, { env: 'dev', handlers: ['clipboard'], teamFrom: [STAGING] });
    const config = { site: jiraApi.site, email: 'tester@example.com', tokenKind: 'classic', issueType: '10001', labels: 'agentic-ui', perBatch: false };
    await env.sw.evaluate(async ([c, staging]) => {
      await chrome.storage.sync.set({ 'handler:jira': c, [`site:${staging}`]: { env: 'staging', connectors: { jira: { project: 'SHOP' } } } });
      await chrome.storage.local.set({ 'secret:handler:jira': { token: 'secret-token' } });
    }, [config, STAGING] as const);
    const note = (id: string, url: string, testId: string, text: string) => ({
      schemaVersion: 1, id, createdAt: '2026-11-19T10:00:00.000Z', comment: `Comment ${id}`, status: 'draft',
      page: { url, title: 'Fixture', viewport: { width: 1280, height: 720, dpr: 1 }, colorScheme: 'light' },
      target: { kind: 'element', elements: [{ selector: `[data-testid="${testId}"]`, tag: 'button', rect: { x: 0, y: 0, width: 1, height: 1 }, anchors: { testId, text } }] },
    });
    jiraApi.live.set('SHOP-180', { status: 'To Do', assignee: null, notes: [note('stg-1', `${STAGING}/`, 'filter-apply', 'Apply filters')], history: [] });
    jiraApi.live.set('SHOP-181', { status: 'To Do', assignee: null, notes: [note('stg-2', `${STAGING}/other-page`, 'title', 'Orders')], history: [] }); // another path
    jiraApi.live.set('SHOP-182', { status: 'To Do', assignee: null, notes: [note('else-1', 'https://elsewhere.example.com/', 'title', 'Orders')], history: [] }); // a site not linked

    await activate(env);
    const tb = toolbar(env.page);
    await expect(tb.locator('.pin.team')).toHaveCount(1);
    const pin = tb.locator('.pin.team', { hasText: '180' });
    // Read with staging's project, though localhost has none.
    const search = jiraApi.calls.find((c) => c.path === '/rest/api/3/search/jql')!;
    expect(JSON.parse(search.body).jql).toContain('project = "SHOP"');
    await pin.click();
    const card = tb.locator('.popover');
    await expect(card.getByText('Comment stg-1')).toBeVisible();
    await expect(card.getByText('Filed on staging.example.com')).toBeVisible();
    await card.getByRole('button', { name: 'Pick' }).click();
    await expect(tb.getByText('You picked SHOP-180.')).toBeVisible();
    expect(jiraApi.live.get('SHOP-180')).toMatchObject({ status: 'To Do', assignee: { accountId: 'acc-tess' } });
    await card.getByRole('button', { name: 'Close' }).click();

    // The side panel lists both staging tickets under localhost; "Show on" opens the local page.
    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    await panel.getByRole('tab', { name: 'Team' }).click();
    const row = panel.locator('.team-note[data-key="SHOP-181"]');
    await expect(row.getByText('on staging.example.com')).toBeVisible();
    await expect(panel.locator('.team-note[data-key="SHOP-182"]')).toHaveCount(0);
    const opened = env.context.waitForEvent('page');
    await row.getByRole('button', { name: 'Show on /other-page' }).click();
    const shown = await opened;
    expect(shown.url()).toBe(`${APP}/other-page`);
  });

  test("a link group shows staging's tickets and its notes in this browser on localhost, lined up by app path, in their own colour", async () => {
    env = await launch();
    jiraApi = await fakeJira();
    const STAGING = 'https://staging.example.com';
    // Localhost's own settings say nothing about staging: the link group does.
    await setSite(env, { env: 'dev', handlers: ['clipboard'] });
    const config = { site: jiraApi.site, email: 'tester@example.com', tokenKind: 'classic', issueType: '10001', labels: 'agentic-ui', perBatch: false };
    const note = (id: string, url: string, testId: string, text: string) => ({
      schemaVersion: 1, id, createdAt: '2026-11-29T10:00:00.000Z', comment: `Comment ${id}`, status: 'draft',
      page: { url, title: 'Fixture', viewport: { width: 1280, height: 720, dpr: 1 }, colorScheme: 'light' },
      target: { kind: 'element', elements: [{ selector: `[data-testid="${testId}"]`, tag: 'button', rect: { x: 0, y: 0, width: 1, height: 1 }, anchors: { testId, text } }] },
    });
    await env.sw.evaluate(async ([c, staging, app, local]) => {
      // Staging serves the app under /agentic-ui (as GitHub Pages does); localhost at the root.
      await chrome.storage.sync.set({
        'handler:jira': c, [`site:${staging}`]: { env: 'staging', connectors: { jira: { project: 'SHOP' } } },
        // Linked on the Linked sites page, with staging listed first.
        'agentic-ui:links': [{ id: 'g1', name: 'Shop', sites: [staging, app], paths: { [staging]: '/agentic-ui' } }],
      });
      await chrome.storage.local.set({ 'secret:handler:jira': { token: 'secret-token' }, [`agentic-ui:${staging}:annotations`]: local });
    }, [config, STAGING, APP, [note('stg-local', `${STAGING}/agentic-ui/`, 'title', 'Orders')]] as const);
    jiraApi.live.set('SHOP-190', { status: 'To Do', assignee: null, notes: [note('stg-9', `${STAGING}/agentic-ui/`, 'filter-apply', 'Apply filters')], history: [] });
    jiraApi.live.set('SHOP-191', { status: 'To Do', assignee: null, notes: [note('stg-10', `${STAGING}/agentic-ui/other-page`, 'title', 'Orders')], history: [] }); // another page

    await activate(env);
    const tb = toolbar(env.page);
    // Staging's ticket, though only staging set the link.
    await expect(tb.locator('.pin.team', { hasText: '190' })).toHaveCount(1);
    // Staging's unsent note from this browser: a numbered pin, marked as made on the linked site.
    const linked = tb.locator('.pin.linked');
    await expect(linked).toHaveCount(1);
    await expect(linked).toHaveAttribute('title', /Made on staging\.example\.com/);

    // A note made here stays under localhost; staging's note stays under staging.
    await addNote(env.page, '[data-testid="filter-apply"]', 'Made on localhost');
    await expect.poll(async () => (await stored(env)).map((a) => a.comment)).toEqual(['Made on localhost']);
    const staged = await env.sw.evaluate(async (k) => ((await chrome.storage.local.get(k))[k] as Array<{ id: string; page: { url: string } }>).map((a) => [a.id, a.page.url]), `agentic-ui:${STAGING}:annotations`);
    // Saved back with its real address on staging.
    expect(staged).toEqual([['stg-local', `${STAGING}/agentic-ui/`]]);
    await expect(tb.locator('.pin:not(.team):not(.cluster)')).toHaveCount(2);
  });

  test('exports a team preset without tokens and imports it', async () => {
    env = await launch();
    await setSite(env, { env: 'staging', handlers: ['jira'] });
    await env.sw.evaluate(async () => {
      await chrome.storage.sync.set({ 'handler:jira': { site: 'https://acme.atlassian.net', email: 'lead@example.com', project: 'SHOP', issueType: '1' } });
      await chrome.storage.local.set({ 'secret:handler:jira': { token: 'lead-secret' } });
    });
    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html#presets`);
    const download = options.waitForEvent('download');
    await options.getByRole('button', { name: 'Export settings' }).click();
    const file = await (await download).path();
    const text = (await import('node:fs')).readFileSync(file!, 'utf8');
    expect(text).not.toContain('lead-secret');
    const preset = JSON.parse(text);
    expect(preset.sites[APP]).toEqual({ env: 'staging', destination: 'jira', agent: false });

    // A tester's fresh profile imports it.
    await env.sw.evaluate(() => Promise.all([chrome.storage.sync.clear(), chrome.storage.local.clear()]));
    await options.reload();
    await options.locator('input[type=file]').setInputFiles(file!);
    await expect(options.getByText(/Imported 1 sites/)).toBeVisible();
    const after = await env.sw.evaluate(() => chrome.storage.sync.get(null));
    expect(after[`site:${APP}`]).toEqual({ env: 'staging', destination: 'jira', agent: false });
    expect(after['handler:jira']).toMatchObject({ project: 'SHOP', email: 'lead@example.com' });
  });
});

// ---- Flow recording ----

/** An unpacked extension's ID: the first 32 hex digits of the SHA-256 of its path, as a–p. */
function extensionId(dir: string): string {
  return [...createHash('sha256').update(dir).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

/**
 * Chrome records a tab only after a real click on the extension's icon, which tests can't
 * make. This flag lifts that rule for one extension.
 */
const CAN_RECORD = () => [`--allowlisted-extension-id=${extensionId(EXT)}`];

// ---- A fake Azure DevOps organization ----

interface AdoCall { method: string; path: string; query: URLSearchParams; headers: IncomingMessage['headers']; body: string }

async function fakeAzureDevOps() {
  const calls: AdoCall[] = [];
  let item = 1233;
  const state = { refuseDelete: false };
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x');
      const path = decodeURIComponent(url.pathname);
      calls.push({ method: req.method ?? 'GET', path, query: url.searchParams, headers: req.headers, body: Buffer.concat(chunks).toString('latin1') });
      const json = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      if (req.headers.authorization !== `Basic ${Buffer.from(':secret-pat').toString('base64')}`) return json(401, {});
      if (path === '/_apis/connectionData') return json(200, { authenticatedUser: { providerDisplayName: 'Tess Tester', descriptor: 'Microsoft.IdentityModel.Claims.ClaimsIdentity;tess' } });
      if (path === '/_apis/projects') return json(200, { value: [{ name: 'Shop' }] });
      if (path === '/Shop/_apis/wit/workitemtypes') return json(200, { value: [{ name: 'Bug' }, { name: 'Task' }] });
      if (path === '/Shop/_apis/wit/workitemtypecategories') return json(200, { value: [] });
      if (path === '/Shop/_apis/wit/classificationnodes/areas') return json(200, { name: 'Shop', children: [{ name: 'Web' }] });
      if (path === '/Shop/_apis/wit/workitemtypes/Bug/fields') return json(200, { value: [{ referenceName: 'Microsoft.VSTS.TCM.ReproSteps', name: 'Repro Steps' }] });
      if (path === '/_apis/projects/Shop/teams') return json(200, { value: [{ id: 't1' }] });
      if (path === '/_apis/projects/Shop/teams/t1/members') {
        return json(200, { value: [{ identity: { displayName: 'Ada Lovelace', uniqueName: 'ada@example.com' } }, { identity: { displayName: 'Sam Rivera', uniqueName: 'sam@example.com' } }] });
      }
      if (req.method === 'POST' && path === '/Shop/_apis/wit/workitems/$Bug') return json(200, { id: ++item });
      if (req.method === 'POST' && path === '/Shop/_apis/wit/attachments') return json(201, { id: 'a', url: `http://x/_apis/wit/attachments/${url.searchParams.get('fileName')}` });
      if (req.method === 'PATCH' && /^\/_apis\/wit\/workitems\/\d+$/.test(path)) return json(200, {});
      if (req.method === 'DELETE' && /^\/Shop\/_apis\/wit\/workitems\/\d+$/.test(path)) {
        if (state.refuseDelete) return json(403, { message: 'TF237111: You do not have permission to delete work items.' });
        return json(200, {});
      }
      json(404, { message: 'not found' });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const org = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { org, calls, state, close: () => new Promise<void>((r) => server.close(() => r())) };
}

test.describe('Azure DevOps from staging', () => {
  let env: Env;
  let ado: Awaited<ReturnType<typeof fakeAzureDevOps>> | undefined;
  test.afterEach(async () => { await env?.context.close(); await ado?.close(); ado = undefined; });

  test('a tester sets up Azure DevOps from the generated form and files notes as work items with attachments', async () => {
    env = await launch();
    ado = await fakeAzureDevOps();
    await setSite(env, { env: 'staging', handlers: ['clipboard', 'azure-devops'] });

    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html#handler-azure-devops`);
    const form = options.locator('#handler-azure-devops');
    await form.getByLabel('Organization URL').fill(ado.org);
    await form.getByLabel('Personal access token').fill('secret-pat');
    await form.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(form.getByText('Connected as Tess Tester.')).toBeVisible();
    await form.getByLabel('Project', { exact: true }).selectOption('Shop');
    await expect(form.getByLabel('Work item type', { exact: true }).locator('option', { hasText: 'Bug' })).toHaveCount(1);
    await form.getByLabel('Work item type', { exact: true }).selectOption('Bug');
    await form.getByLabel('Area path', { exact: true }).selectOption('Shop\\Web');
    await form.getByLabel('Default assignee', { exact: true }).selectOption('ada@example.com');
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form.getByText('Saved.')).toBeVisible();
    const syncStore = await env.sw.evaluate(() => chrome.storage.sync.get('handler:azure-devops'));
    expect(JSON.stringify(syncStore)).not.toContain('secret-pat');
    expect(syncStore['handler:azure-devops']).toMatchObject({ org: ado.org, project: 'Shop', workItemType: 'Bug', areaPath: 'Shop\\Web', assignee: 'ada@example.com' });
    await options.close();

    // One note keeps the default assignee, one picks its own and files right away.
    await activate(env);
    const tb = toolbar(env.page);
    await addNote(env.page, '[data-testid="filter-apply"]', 'Make this button full width on mobile');
    await expect.poll(async () => (await stored(env)).length).toBe(1);
    await env.page.click('[data-testid="filters"] h2');
    const assignee = tb.locator('[data-field="azure-devops-assignee"]');
    await expect(assignee.locator('option:checked')).toHaveText('Default (Ada Lovelace)');
    await assignee.selectOption('sam@example.com');
    await tb.locator('[data-field="azure-devops-send-now"]').check();
    await tb.locator('textarea').fill('Heading should be bolder');
    await tb.getByRole('button', { name: 'Add note' }).click();
    await expect(tb.locator('.pin-key')).toHaveText('#1234');

    // The other note goes from the side panel.
    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    await panel.getByRole('button', { name: 'Send to Azure DevOps (1)' }).click();
    await expect(panel.getByText('Filed 1 work item: #1235.')).toBeVisible();
    await expect(panel.getByRole('link', { name: '#1235' }).first()).toBeVisible();

    const created = ado.calls.filter((c) => c.method === 'POST' && c.path === '/Shop/_apis/wit/workitems/$Bug');
    expect(created).toHaveLength(2);
    const fields = (c: AdoCall) => Object.fromEntries((JSON.parse(c.body) as Array<{ path: string; value: unknown }>).map((o) => [o.path.replace('/fields/', ''), o.value]));
    expect(created[0]!.headers['content-type']).toBe('application/json-patch+json');
    expect(created[0]!.headers.cookie).toBeUndefined();
    expect(fields(created[0]!)).toMatchObject({ 'System.AssignedTo': 'sam@example.com', 'System.AreaPath': 'Shop\\Web', 'System.Tags': 'agentic-ui; staging' });
    expect(fields(created[1]!)).toMatchObject({ 'System.Title': '[UI] Button "Apply filters": Make this button full width on mobile', 'System.AssignedTo': 'ada@example.com' });
    expect(String(fields(created[1]!)['Microsoft.VSTS.TCM.ReproSteps'])).toContain('Agent context (annotation.json)');
    const uploads = ado.calls.filter((c) => c.path === '/Shop/_apis/wit/attachments').map((c) => c.query.get('fileName'));
    expect(uploads).toEqual(['screenshot.webp', 'annotation.json', 'screenshot.webp', 'annotation.json']);
    expect(ado.calls.filter((c) => c.method === 'PATCH')).toHaveLength(2);

    const notes = await stored(env);
    expect(notes.map((n) => n.extensions?.azureDevOps?.id).sort()).toEqual([1234, 1235]);
    expect(notes.every((n) => n.extensions.azureDevOps.attachments === 'done' && n.sentTo?.includes('azure-devops'))).toBe(true);
  });

  test('deleting a filed note asks, then moves its work item to the Recycle Bin; a refusal keeps the note', async () => {
    env = await launch();
    ado = await fakeAzureDevOps();
    await setSite(env, { env: 'staging', handlers: ['clipboard', 'azure-devops'] });
    await env.sw.evaluate(async (org) => {
      await chrome.storage.sync.set({ 'handler:azure-devops': { org, project: 'Shop', workItemType: 'Bug', tags: 'agentic-ui', perBatch: false } });
      await chrome.storage.local.set({ 'secret:handler:azure-devops': { token: 'secret-pat' }, 'pref:azure-devops-send-now': true });
    }, ado.org);

    await activate(env);
    const tb = toolbar(env.page);
    await addNote(env.page, '[data-testid="filter-apply"]', 'Use the primary color');
    await expect(tb.locator('.pin-key')).toHaveText('#1234');

    ado.state.refuseDelete = true;
    await tb.locator('.pin').first().click();
    await tb.getByRole('button', { name: 'More actions' }).click();
    await tb.getByRole('menuitem', { name: 'Delete note' }).click();
    const confirm = tb.getByRole('alertdialog', { name: 'Delete note' });
    await expect(confirm).toContainText('Also delete #1234 in Azure DevOps?');
    await confirm.getByRole('button', { name: 'Delete note and #1234' }).click();
    await expect(tb.locator('.toast')).toContainText('Delete and restore work items');
    expect((await stored(env)).length).toBe(1);

    ado.state.refuseDelete = false;
    await confirm.getByRole('button', { name: 'Delete note and #1234' }).click();
    await expect(tb.locator('.toast')).toContainText('Moved #1234 to the Azure DevOps Recycle Bin.');
    await expect.poll(async () => (await stored(env)).length).toBe(0);
  });
});

test.describe('Flow', () => {
  let env: Env;
  let jiraApi: Awaited<ReturnType<typeof fakeJira>> | undefined;
  let daemon: Daemon | undefined;
  test.afterEach(async () => { await env?.context.close(); await jiraApi?.close(); jiraApi = undefined; await daemon?.close(); daemon = undefined; });

  test('without a click on the icon, explains how to start recording', async () => {
    env = await launch();
    await activate(env);
    const tb = toolbar(env.page);
    await tb.locator('[data-action="flow"]').click();
    await expect(tb.getByText(/To record this page, click the extension icon/)).toBeVisible();
    await expect(tb.locator('[data-action="flow"]')).not.toHaveAttribute('aria-pressed', 'true');
  });

  test('records the tab through a page load, then files it to Jira with a title and description from the page', async () => {
    env = await launch(APP, '/', CAN_RECORD());
    jiraApi = await fakeJira();
    await setSite(env, { env: 'staging', handlers: ['clipboard', 'jira'] });
    await env.sw.evaluate(async (site) => {
      await chrome.storage.sync.set({ 'handler:jira': { site, email: 'tester@example.com', tokenKind: 'classic', project: 'SHOP', issueType: '10001', labels: 'agentic-ui', perBatch: false } });
      await chrome.storage.local.set({ 'secret:handler:jira': { token: 'secret-token' } });
    }, jiraApi.site);
    await activate(env);
    const tb = () => toolbar(env.page);
    const flow = () => tb().locator('[data-action="flow"]');
    await flow().click();
    await expect(flow()).toHaveAttribute('aria-pressed', 'true');
    await expect(tb().locator('.clock')).toHaveText('0:01', { timeout: 5000 });

    // A note while recording is step 1, with a numbered pin.
    await addNote(env.page, '[data-testid="filter-apply"]', 'Apply does nothing');
    await expect(tb().locator('.pin.step')).toHaveText('1');
    await expect(tb().locator('.pin.step')).toHaveAttribute('aria-label', 'Step 1: Apply does nothing');
    await env.page.evaluate(() => console.error('Filters failed to save'));
    await expect(tb().locator('[data-flow-count="error"] .n')).toHaveText('1');

    // The toolbar comes back after a page load, still recording.
    await env.page.reload();
    await expect(flow()).toHaveAttribute('aria-pressed', 'true');
    await env.page.waitForTimeout(1000);

    // Stop: the form opens on the same page; no new tab.
    const pages = env.context.pages().length;
    await flow().click();
    await expect(tb().getByRole('heading', { name: /Flow recorded/ })).toBeVisible();
    await expect(tb().locator('[data-field="flow-title"]')).toBeFocused();
    await expect(tb().getByText('1 numbered step, with their screenshots.')).toBeVisible();
    await expect(tb().getByText('While recording: 1 error. They\'re sent with it.')).toBeVisible();
    // Steps go with the flow, not on their own.
    await expect(tb().locator('[data-handler="jira"]')).toBeDisabled();
    expect(env.context.pages()).toHaveLength(pages);
    // Can't start another until this one is sent or discarded.
    await expect(flow()).toBeDisabled();

    await tb().locator('[data-field="flow-title"]').fill('Filters reset after reload');
    await tb().locator('[data-field="flow-description"]').fill('Apply a filter, reload: the filter is gone.');
    await tb().locator('[data-action="send-flow"]').click();
    await expect(tb().getByText('Filed SHOP-142 with the video.')).toBeVisible();
    await expect(tb().locator('[data-action="open-flow-issue"]')).toHaveAttribute('href', `${jiraApi.site}/browse/SHOP-142`);

    const create = jiraApi.calls.find((c) => c.method === 'POST' && c.path === '/rest/api/3/issue')!;
    // The fake keeps bodies as latin1, for the binary uploads.
    const { fields } = JSON.parse(Buffer.from(create.body, 'latin1').toString('utf8')) as { fields: { summary: string; labels: string[]; description: unknown } };
    expect(fields.summary).toBe('Filters reset after reload');
    expect(fields.labels).toEqual(['agentic-ui', 'staging']);
    const text = JSON.stringify(fields.description);
    expect(text).toContain('Apply a filter, reload: the filter is gone.');
    expect(text).toContain('Recorded flow');
    expect(text).toContain('Apply does nothing');
    expect(text).toContain('Problems while recording: 1 error');
    expect(text).toContain('Error: Filters failed to save');
    const vp = env.page.viewportSize()!;
    expect(text).toContain(`Video: ${vp.width}×${vp.height}, attached as flow-`);

    const upload = jiraApi.calls.find((c) => c.path === '/rest/api/3/issue/SHOP-142/attachments')!;
    expect(upload.headers['content-type']).toMatch(/^multipart\/form-data/);
    expect(upload.body).toMatch(/filename="flow-\d{4}-\d{2}-\d{2}-\d{4}\.mp4"\r\nContent-Type: video\/mp4/);
    expect(upload.body.length).toBeGreaterThan(5_000);
    const files = jiraApi.calls.filter((c) => c.path === '/rest/api/3/issue/SHOP-142/attachments').map((c) => [...c.body.matchAll(/filename="([^"]+)"/g)].map((m) => m[1])).flat();
    expect(files.slice(1)).toEqual(['step-1.webp', 'flow.json']);
    // The issue has the video: the browser's copy is gone.
    const chunks = await env.sw.evaluate(() => new Promise<number>((resolve) => {
      const req = indexedDB.open('agentic-ui-flows');
      req.onsuccess = () => { const c = req.result.transaction('chunks').objectStore('chunks').count(); c.onsuccess = () => resolve(c.result); };
    }));
    expect(chunks).toBe(0);
    await expect(tb().locator('[data-action="watch-flow"]')).toHaveCount(0);
    // The step is now filed in the flow's issue.
    const [step] = await stored(env);
    expect(step).toMatchObject({ flow: { step: 1 }, sentTo: ['jira'], extensions: { jira: { key: 'SHOP-142' } } });

    // Done: the form closes and Flow is ready again.
    await tb().getByRole('button', { name: 'Close' }).click();
    await expect(tb().getByRole('heading', { name: /Flow/ })).toHaveCount(0);
    await expect(flow()).toBeEnabled();
  });

  test('sends a flow to Claude Code with its steps and video, then also files it to Jira', async () => {
    env = await launch(APP, '/', CAN_RECORD());
    jiraApi = await fakeJira();
    const root = mkdtempSync(path.join(tmpdir(), 'agentic-ui-proj-'));
    const paired: PairedClient[] = [];
    const TOKEN = 'main-token-0123456789abcdef';
    daemon = await startDaemon({ root, port: 0, token: TOKEN, paired, savePaired: (p) => paired.splice(0, paired.length, ...p) });
    const d = daemon;
    const { code } = await (await fetch(`${d.url}/pair/start`, { method: 'POST', headers: { 'x-agentic-ui-token': TOKEN } })).json() as { code: string };
    await env.sw.evaluate(async ({ url, code, origin }) => {
      const r = await (await fetch(`${url}/pair/complete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json() as { token: string };
      await chrome.storage.local.set({ [`bridge:${origin}`]: { port: Number(new URL(url).port), token: r.token, project: 'proj' } });
    }, { url: d.url, code, origin: APP });
    await setSite(env, { handlers: ['jira', 'mcp'] });
    await env.sw.evaluate(async (site) => {
      await chrome.storage.sync.set({ 'handler:jira': { site, email: 'tester@example.com', tokenKind: 'classic', project: 'SHOP', issueType: '10001', labels: 'agentic-ui', perBatch: false } });
      await chrome.storage.local.set({ 'secret:handler:jira': { token: 'secret-token' } });
    }, jiraApi.site);
    await activate(env);
    const tb = () => toolbar(env.page);
    const flow = () => tb().locator('[data-action="flow"]');
    await flow().click();
    await expect(tb().locator('.clock')).toHaveText('0:01', { timeout: 5000 });
    await addNote(env.page, '[data-testid="filter-apply"]', 'Apply does nothing');
    await env.page.evaluate(() => console.error('Filters failed to save'));
    await expect(tb().locator('[data-flow-count="error"] .n')).toHaveText('1');
    await env.page.waitForTimeout(1000);
    await flow().click();

    // A button for each destination; one is the main one.
    // No agent has connected to this bridge yet, so it isn't named.
    const toClaude = tb().locator('[data-action="send-flow"][data-to="coding agent"]');
    await expect(tb().locator('[data-action="send-flow"][data-to="Jira"]')).toBeEnabled();
    await expect(toClaude).toBeEnabled();
    await expect(tb().locator('[data-action="send-flow"].primary')).toHaveCount(1);
    await tb().locator('[data-field="flow-title"]').fill('Filters reset after reload');
    await toClaude.click();
    await expect(tb().getByText(/^Sent the flow to your coding agent with its 1 step\. The video is in the project at \.agentic-ui\/flows\/flow-.+\.(mp4|webm)\.$/)).toBeVisible();

    const notes = d.store.list(['pending']);
    const flowNote = notes.find((a) => a.id.startsWith('flow-'))!;
    const step = notes.find((a) => a.flow)!;
    expect(flowNote.comment).toContain('Filters reset after reload');
    expect(flowNote.comment).toContain('Error: Filters failed to save');
    expect(flowNote.comment).toContain(`(annotation ${step.id})`);
    const video = (flowNote.extensions!.flow as { video: string }).video;
    expect(statSync(path.join(root, video)).size).toBeGreaterThan(5_000);
    // The step is sent too, and its pin follows Claude.
    const [local] = await stored(env);
    expect(local).toMatchObject({ status: 'pending', sentTo: ['mcp'], flow: { step: 1 } });

    // The same flow can go to Jira too, with the same title.
    await tb().locator('[data-action="send-flow"][data-to="Jira"]').click();
    await expect(tb().getByText('Filed SHOP-142 with the video.')).toBeVisible();
    await expect(tb().getByText(/^Sent the flow to your coding agent/)).toBeVisible();
    await expect(tb().locator('[data-action="send-flow"]')).toHaveCount(0);
    const create = jiraApi.calls.find((c) => c.method === 'POST' && c.path === '/rest/api/3/issue')!;
    expect(Buffer.from(create.body, 'latin1').toString('utf8')).toContain('Filters reset after reload');
  });

  test("a teammate's issue the user picked goes to the coding agent from its card, as the user's own note", async () => {
    env = await launch();
    jiraApi = await fakeJira();
    const root = mkdtempSync(path.join(tmpdir(), 'agentic-ui-proj-'));
    const paired: PairedClient[] = [];
    const TOKEN = 'main-token-0123456789abcdef';
    daemon = await startDaemon({ root, port: 0, token: TOKEN, paired, savePaired: (p) => paired.splice(0, paired.length, ...p) });
    const d = daemon;
    const { code } = await (await fetch(`${d.url}/pair/start`, { method: 'POST', headers: { 'x-agentic-ui-token': TOKEN } })).json() as { code: string };
    await env.sw.evaluate(async ({ url, code, origin }) => {
      const r = await (await fetch(`${url}/pair/complete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json() as { token: string };
      await chrome.storage.local.set({ [`bridge:${origin}`]: { port: Number(new URL(url).port), token: r.token, project: 'proj' } });
    }, { url: d.url, code, origin: APP });
    await setSite(env, { handlers: ['jira', 'mcp'] });
    await env.sw.evaluate(async (site) => {
      await chrome.storage.sync.set({ 'handler:jira': { site, email: 'tester@example.com', tokenKind: 'classic', project: 'SHOP', issueType: '10001', labels: 'agentic-ui', perBatch: false } });
      await chrome.storage.local.set({ 'secret:handler:jira': { token: 'secret-token' } });
    }, jiraApi.site);
    jiraApi.live.set('SHOP-170', { status: 'To Do', assignee: null, history: [], notes: [{
      schemaVersion: 1, id: 'free-1', createdAt: '2026-11-13T10:00:00.000Z', comment: 'Apply does nothing', status: 'draft',
      page: { url: `${APP}/`, title: 'Fixture', viewport: { width: 1280, height: 720, dpr: 1 }, colorScheme: 'light' },
      target: { kind: 'element', elements: [{ selector: '[data-testid="filter-apply"]', tag: 'button', rect: { x: 0, y: 0, width: 1, height: 1 }, anchors: { testId: 'filter-apply', text: 'Apply filters' } }] },
    }] });
    // One the user picked earlier, sent later from the side panel.
    jiraApi.live.set('SHOP-171', { status: 'In Progress', assignee: { accountId: 'acc-tess', displayName: 'Tess Tester' }, history: [], notes: [{
      schemaVersion: 1, id: 'mine-2', createdAt: '2026-11-13T10:00:00.000Z', comment: 'Title is cut off', status: 'draft',
      page: { url: `${APP}/`, title: 'Fixture', viewport: { width: 1280, height: 720, dpr: 1 }, colorScheme: 'light' },
      target: { kind: 'element', elements: [{ selector: '[data-testid="title"]', tag: 'h1', rect: { x: 0, y: 0, width: 1, height: 1 }, anchors: { testId: 'title', text: 'Orders' } }] },
    }] });

    await activate(env);
    const tb = toolbar(env.page);
    await tb.locator('.pin.team', { hasText: '170' }).click();
    const card = tb.locator('.popover');
    await expect(card.getByText('Apply does nothing')).toBeVisible();
    // Not the user's yet: nothing to send.
    await expect(card.locator('[data-action="team-send"]')).toHaveCount(0);
    await card.getByRole('button', { name: 'Pick' }).click();
    await expect(card.getByText('Picked by you')).toBeVisible();
    const send = card.locator('[data-action="team-send"][data-handler="mcp"]');
    await expect(send).toBeEnabled();
    await send.click();

    // The agent gets it, with the ticket it came from.
    await expect.poll(() => d.store.list(['pending']).map((a) => a.id)).toEqual(['free-1']);
    const [sent] = d.store.list(['pending']);
    expect(sent!.comment).toBe('Apply does nothing');
    expect(sent!.extensions).toMatchObject({ picked: 'SHOP-170', pickedFrom: 'jira' });
    // Now the user's note: one numbered pin following the agent, its team pin gone, and not filed to Jira again.
    await expect(tb.locator('.pin.team')).toHaveCount(1);
    await expect(tb.locator('.pin.team.mine', { hasText: '171' })).toHaveCount(1);
    await expect(tb.locator('.pin.s-pending')).toHaveCount(1);
    const [local] = await stored(env);
    expect(local).toMatchObject({ id: 'free-1', status: 'pending', sentTo: ['mcp'] });
    expect(jiraApi.calls.some((c) => c.method === 'POST' && c.path === '/rest/api/3/issue')).toBe(false);
    // Sent to fix: To Do moved to In Progress.
    await expect.poll(() => jiraApi!.live.get('SHOP-170')!.status).toBe('In Progress');

    // One the user picked earlier goes from the side panel's Team tab: Send to agent shows it on its page and sends it.
    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    await panel.getByRole('tab', { name: 'Team' }).click();
    const row = panel.locator('.team-note[data-key="SHOP-171"]');
    await expect(row.getByText('Picked by you')).toBeVisible();
    await row.locator('[data-action="team-send"]').click();
    await expect.poll(() => d.store.list(['pending']).map((a) => a.id).sort()).toEqual(['free-1', 'mine-2']);
    await expect(tb.locator('.pin.team')).toHaveCount(0);
    await panel.close();
  });

  test('Improve drafts through a paired coding agent: paired on Connect AI, no API key', async () => {
    env = await launch();
    const root = mkdtempSync(path.join(tmpdir(), 'agentic-ui-proj-'));
    const paired: PairedClient[] = [];
    const TOKEN = 'main-token-0123456789abcdef';
    daemon = await startDaemon({ root, port: 0, token: TOKEN, paired, savePaired: (p) => paired.splice(0, paired.length, ...p) });
    const d = daemon;
    await setSite(env, { env: 'staging', handlers: ['clipboard'] });

    // Connect AI: pick the coding agent and pair with the code the agent shows.
    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html#connect-ai`);
    await options.locator('[data-ai="agent"]').check();
    await expect(options.locator('#connect-ai')).toContainText('/agentic-ui:pair');
    await options.locator('#connect-ai [data-action="connect-ai"]').click();
    await expect(options.locator('[data-connect="status"]')).toContainText('Pair your agent first');
    const { code } = await (await fetch(`${d.url}/pair/start`, { method: 'POST', headers: { 'x-agentic-ui-token': TOKEN } })).json() as { code: string };
    await options.locator('#connect-ai-code').fill(code);
    await options.locator('[data-action="pair-agent"]').click();
    await expect(options.locator('[data-connect="pair"]')).toContainText(`Paired with ${path.basename(root)}. No agent is running there right now.`);
    await options.locator('#connect-ai [data-action="connect-ai"]').click();
    await expect(options.locator('[data-connect="status"]')).toContainText('Connected. Start your agent');

    // An agent session on that bridge, answering ticket requests the way Claude Code would through its tools.
    const requests: Array<{ user: string; image?: string; schema?: unknown }> = [];
    const agent = new BridgeSession(new DaemonClient(root, { port: d.port, token: TOKEN }, () => {}), 'agent-1', 'Claude Code');
    await agent.hello('claude-code test');
    const listening = agent.listen(async ({ inbox }) => {
      for (const e of inbox) {
        if (e.type !== 'draft') continue;
        const r = await agent.ticketRequest(e.id);
        requests.push(r);
        await agent.submitTicket(e.id, { text: JSON.stringify({
          question: '', options: [], title: 'Apply filters button too narrow on mobile', summary: 'The Apply filters button is too narrow.',
          expected: 'Full width below 640px', actual: 'Fixed 120px width', steps: ['Open the filters'], severity: 'High', severityReason: 'Hard to tap', type: 'Visual',
        }) });
      }
    }, { retryMs: 50 });
    try {
      await options.reload();
      await expect(options.locator('#connect-ai .conn-state')).toContainText('Connected: Claude Code');
      await options.close();

      await activate(env);
      const tb = toolbar(env.page);
      await expect(tb.locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'true');
      await env.page.click('[data-testid="filter-apply"]');
      await tb.locator('textarea').fill('button too small');
      await expect(tb.locator('[data-action="improve"]')).toHaveAttribute('title', /Sends the note and screenshot to Claude Code on this computer/);
      await tb.locator('[data-action="improve"]').click();
      await expect(tb.locator('.imp-title')).toHaveText('Apply filters button too narrow on mobile');
      expect(requests).toHaveLength(1);
      expect(requests[0]!.user).toContain("Tester's note: button too small");
      expect(requests[0]!.image).toMatch(/^data:image\//);
      expect(requests[0]!.schema).toMatchObject({ type: 'object' });
      await tb.locator('[data-action="improve-use"]').click();
      const [n] = await stored(env);
      expect(n!.report).toMatchObject({ severity: 'High', expected: 'Full width below 640px', by: 'Claude Code' });
    } finally {
      listening.stop();
    }
  });

  test("a note's own card sends it to the coding agent, once", async () => {
    env = await launch();
    const root = mkdtempSync(path.join(tmpdir(), 'agentic-ui-proj-'));
    const paired: PairedClient[] = [];
    const TOKEN = 'main-token-0123456789abcdef';
    daemon = await startDaemon({ root, port: 0, token: TOKEN, paired, savePaired: (p) => paired.splice(0, paired.length, ...p) });
    const d = daemon;
    const { code } = await (await fetch(`${d.url}/pair/start`, { method: 'POST', headers: { 'x-agentic-ui-token': TOKEN } })).json() as { code: string };
    await env.sw.evaluate(async ({ url, code, origin }) => {
      const r = await (await fetch(`${url}/pair/complete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json() as { token: string };
      await chrome.storage.local.set({ [`bridge:${origin}`]: { port: Number(new URL(url).port), token: r.token, project: 'proj' } });
    }, { url: d.url, code, origin: APP });
    await setSite(env, { handlers: ['mcp'] });
    await activate(env);
    const tb = toolbar(env.page);
    await addNote(env.page, '[data-testid="filter-apply"]', 'Apply does nothing');
    await tb.locator('[data-action="annotate"]').click();
    await tb.locator('.pin').first().click();
    const card = tb.locator('.popover');
    await expect(card.locator('textarea')).toHaveValue('Apply does nothing');
    await card.locator('[data-action="send-note"]').click();
    await expect.poll(() => d.store.list(['pending']).map((a) => a.comment)).toEqual(['Apply does nothing']);
    // Sent: the pin follows the agent, and its card has nothing more to send.
    await expect(tb.locator('.pin.s-pending')).toHaveCount(1);
    await expect(card.locator('[data-action="send-note"]')).toHaveCount(0);
  });

  test('Video + replay: records the page\'s DOM through a page load, replays it, and sends it to the coding agent and Jira', async () => {
    env = await launch(APP, '/', CAN_RECORD());
    jiraApi = await fakeJira();
    const root = mkdtempSync(path.join(tmpdir(), 'agentic-ui-proj-'));
    const paired: PairedClient[] = [];
    const TOKEN = 'main-token-0123456789abcdef';
    daemon = await startDaemon({ root, port: 0, token: TOKEN, paired, savePaired: (p) => paired.splice(0, paired.length, ...p) });
    const d = daemon;
    const { code } = await (await fetch(`${d.url}/pair/start`, { method: 'POST', headers: { 'x-agentic-ui-token': TOKEN } })).json() as { code: string };
    await env.sw.evaluate(async ({ url, code, origin }) => {
      const r = await (await fetch(`${url}/pair/complete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json() as { token: string };
      await chrome.storage.local.set({ [`bridge:${origin}`]: { port: Number(new URL(url).port), token: r.token, project: 'proj' } });
    }, { url: d.url, code, origin: APP });
    await setSite(env, { handlers: ['jira', 'mcp'] });
    await env.sw.evaluate(async (site) => {
      await chrome.storage.sync.set({ 'handler:jira': { site, email: 'tester@example.com', tokenKind: 'classic', project: 'SHOP', issueType: '10001', labels: 'agentic-ui', perBatch: false } });
      await chrome.storage.local.set({ 'secret:handler:jira': { token: 'secret-token' } });
    }, jiraApi.site);
    await activate(env);
    const tb = () => toolbar(env.page);
    const flow = () => tb().locator('[data-action="flow"]');

    // Video is the default; the menu next to Flow picks Video + replay for this recording.
    const mode = tb().locator('[data-action="flow-mode"]');
    await expect(mode).toHaveAttribute('aria-label', 'What Flow records: video');
    await mode.click();
    await expect(tb().locator('[data-flow-mode="video"]')).toHaveAttribute('aria-checked', 'true');
    await tb().locator('[data-flow-mode="replay"]').click();
    await expect(mode).toHaveAttribute('aria-label', 'What Flow records: video and replay');

    await flow().click();
    await expect(tb().locator('.clock')).toHaveText('0:01', { timeout: 5000 });
    await expect(mode).toHaveCount(0);
    await addNote(env.page, '[data-testid="filter-apply"]', 'Spinner never stops');
    // A real click, outside annotate mode, and what it changed.
    await tb().locator('[data-action="annotate"]').click();
    await env.page.click('[data-testid="filter-apply"]');
    await env.page.evaluate(() => document.querySelector('[data-testid="filter-apply"]')!.classList.add('is-loading'));
    await env.page.waitForTimeout(1200);
    // A new page starts again with a full snapshot.
    await env.page.reload();
    await expect(flow()).toHaveAttribute('aria-pressed', 'true');
    await env.page.waitForTimeout(1500);
    await flow().click();
    await expect(tb().getByRole('heading', { name: /Flow recorded/ })).toBeVisible();

    const replay = await env.sw.evaluate(() => new Promise<Array<{ type: number; data: any }>>((resolve) => {
      const req = indexedDB.open('agentic-ui-flows');
      req.onsuccess = () => { const r = req.result.transaction('replay').objectStore('replay').getAll(); r.onsuccess = () => resolve(r.result.flatMap((x: { events: [] }) => x.events)); };
    }));
    expect(replay.filter((e) => e.type === 2)).toHaveLength(2);
    // The toolbar isn't in the replay.
    expect(JSON.stringify(replay)).not.toContain('Flow recorded');

    // The flow page has a Replay tab with the player and the step marked.
    const review = env.context.waitForEvent('page');
    await tb().locator('[data-action="watch-flow"]').click();
    const p = await review;
    await p.getByRole('tab', { name: 'Replay' }).click();
    await expect(p.locator('.rr-player')).toBeVisible();
    // Only one of them shows at a time.
    await expect(p.locator('video')).toBeHidden();
    await expect(p.locator('.aui-markers')).toContainText('Spinner never stops');
    await expect(p.getByRole('button', { name: 'Download replay' })).toBeVisible();
    await env.page.bringToFront();

    // To the coding agent: flow.json with the events, saved in the project, and the note says how to read it.
    await tb().locator('[data-action="send-flow"][data-to="coding agent"]').click();
    await expect(tb().getByText(/The replay is at \.agentic-ui\/flows\/flow-.+\.json\.$/)).toBeVisible();
    const flowNote = d.store.list(['pending']).find((a) => a.id.startsWith('flow-'))!;
    expect(flowNote.comment).toContain('the inspect_flow tool');
    const session = new BridgeSession(new DaemonClient(root, { port: d.port, token: TOKEN }, () => {}));
    const file = session.flowReplay(flowNote)!;
    expect(file.replay!.events.length).toBe(replay.length);
    const { inspectFlow } = await import('@agentic-ui/core');
    const timeline = inspectFlow(file);
    expect(timeline).toContain('Clicked button[data-testid="filter-apply"] "Apply filters"');
    expect(timeline).toMatch(/got class is-loading/);
    expect(inspectFlow(file, { step: 1, around: 0 })).toContain('data-testid="filter-apply"');

    // To Jira: flow-replay.html and flow.json next to the video.
    await tb().locator('[data-action="send-flow"][data-to="Jira"]').click();
    await expect(tb().getByText('Filed SHOP-142 with the video.')).toBeVisible();
    const files = jiraApi.calls.filter((c) => c.path === '/rest/api/3/issue/SHOP-142/attachments').map((c) => [...c.body.matchAll(/filename="([^"]+)"/g)].map((m) => m[1])).flat();
    expect(files.slice(1)).toEqual(['step-1.webp', 'flow.json', 'flow-replay.html']);
    const create = jiraApi.calls.find((c) => c.method === 'POST' && c.path === '/rest/api/3/issue')!;
    expect(Buffer.from(create.body, 'latin1').toString('utf8')).toContain('Replay: flow-replay.html');
  });

  test('offers no replay where screenshots are off', async () => {
    env = await launch();
    await setSite(env, { screenshots: false, flowReplay: true });
    await activate(env);
    await expect(toolbar(env.page).locator('[data-action="flow"]')).toBeVisible();
    await expect(toolbar(env.page).locator('[data-action="flow-mode"]')).toHaveCount(0);
  });

  test('Replay tab: keeps the last minutes, makes a replay of a range, and files it to Jira without a video', async () => {
    env = await launch();
    jiraApi = await fakeJira();
    await setSite(env, { keepReplay: true, handlers: ['jira'] });
    await env.sw.evaluate(async (site) => {
      await chrome.storage.sync.set({ 'handler:jira': { site, email: 'tester@example.com', tokenKind: 'classic', project: 'SHOP', issueType: '10001', labels: 'agentic-ui', perBatch: false } });
      await chrome.storage.local.set({ 'secret:handler:jira': { token: 'secret-token' } });
    }, jiraApi.site);
    await activate(env);
    const tb = () => toolbar(env.page);
    // Using the page as usual, with no Flow pressed.
    await tb().locator('[data-action="annotate"]').click();
    await env.page.click('[data-testid="filter-apply"]');
    await env.page.evaluate(() => { document.querySelector('[data-testid="filter-apply"]')!.classList.add('is-loading'); console.error('Save failed'); });
    // Batches go out every 2 seconds.
    await env.page.waitForTimeout(3000);

    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    await panel.locator('#tab-replay').click();
    const moments = panel.locator('.moments');
    await expect(moments).toContainText('Clicked button[data-testid="filter-apply"] "Apply filters"');
    await expect(moments).toContainText('Error: Save failed');
    await expect(panel.locator('.timeline .mark.error')).toHaveCount(1);
    // Newest first.
    await expect(moments.locator('li').first()).toContainText('Error: Save failed');
    // Quick ranges, and a moment in the list starts the replay just before it.
    await panel.locator('[data-preset="Infinity"]').click();
    await expect(panel.locator('.range-label')).toContainText('to the end');
    // Less kept than 15 seconds of activity: that range isn't offered.
    await expect(panel.locator('[data-preset="15000"]')).toBeDisabled();
    await moments.locator('.moment', { hasText: 'Clicked' }).click();
    await expect(panel.locator('.range-label')).toContainText('to the end');
    await expect(moments).toContainText('Clicked');
    // New activity shows up on its own, while the range follows the end.
    await env.page.bringToFront();
    await env.page.click('[data-testid="filter-apply"]');
    await expect(panel.locator('.moments li', { hasText: 'Clicked' })).toHaveCount(2, { timeout: 12_000 });
    // The Cost section is turned off for now.
    await expect(panel.locator('.cost')).toHaveCount(0);
    await panel.locator('[data-action="kept-preview"]').click();
    await expect(panel.locator('#kept-preview .rr-player')).toBeVisible();
    await panel.locator('[data-action="kept-make"]').click();
    await expect(panel.getByText('Replay made. Add a title in the toolbar on the page and send it.')).toBeVisible();

    // The flow form opens on the page, like a recorded flow.
    await env.page.bringToFront();
    await expect(tb().getByRole('heading', { name: /Replay made/ })).toBeVisible();
    await expect(tb().getByText(/While recording: 1 error/)).toBeVisible();
    // Its page: the replay alone, no empty video player, and it plays exactly the range picked.
    const review = env.context.waitForEvent('page');
    await tb().locator('[data-action="watch-flow"]').click();
    const rp = await review;
    await expect(rp.getByRole('heading', { name: 'Replay made' })).toBeVisible();
    await expect(rp.locator('.rr-player')).toBeVisible();
    await expect(rp.locator('video')).toHaveCount(0);
    const span = await env.sw.evaluate(() => new Promise<{ first: number; startedAt: number }>((resolve) => {
      const req = indexedDB.open('agentic-ui-flows');
      req.onsuccess = () => {
        const t = req.result.transaction(['flows', 'replay']);
        const flows = t.objectStore('flows').getAll();
        const rows = t.objectStore('replay').getAll();
        t.oncomplete = () => {
          const flow = (flows.result as Array<{ kept?: boolean; id: string; startedAt: number }>).find((f) => f.kept)!;
          const ev = (rows.result as Array<{ flow: string; events: Array<{ timestamp: number }> }>).filter((r) => r.flow === flow.id).flatMap((r) => r.events);
          req.result.close();
          resolve({ first: Math.min(...ev.map((e) => e.timestamp)), startedAt: flow.startedAt });
        };
      };
    }));
    expect(span.first).toBe(span.startedAt);
    await env.page.bringToFront();
    await tb().locator('[data-field="flow-title"]').fill('Apply spins forever');
    await tb().locator('[data-action="send-flow"]').click();
    await expect(tb().getByText('Filed SHOP-142 with the replay.')).toBeVisible();
    const files = jiraApi.calls.filter((c) => c.path === '/rest/api/3/issue/SHOP-142/attachments').map((c) => [...c.body.matchAll(/filename="([^"]+)"/g)].map((m) => m[1])).flat();
    expect(files).toEqual(['flow.json', 'flow-replay.html']);
    const create = jiraApi.calls.find((c) => c.method === 'POST' && c.path === '/rest/api/3/issue')!;
    const body = Buffer.from(create.body, 'latin1').toString('utf8');
    expect(body).toContain('There is no video');
    expect(body).not.toContain('Video: ');

    // Clear (clicked twice to confirm) deletes what's kept; the replay already made stays.
    await panel.bringToFront();
    await panel.locator('[data-action="kept-clear"]').click();
    await expect(panel.locator('[data-action="kept-clear"]')).toHaveText('Clear all tabs?');
    await panel.locator('[data-action="kept-clear"]').click();
    await expect(panel.getByText('Nothing kept yet')).toBeVisible();
    await expect(panel.getByText('Cleared. What happens from now on is kept again.')).toBeVisible();
    // Keeping goes on: the page starts again with a new snapshot, and what was before is gone.
    await env.page.bringToFront();
    await env.page.click('[data-testid="filter-apply"]');
    await expect(panel.locator('.moments')).toContainText('Clicked', { timeout: 15_000 });
    await expect(panel.locator('.moments li', { hasText: 'Clicked' })).toHaveCount(1);
    await expect(panel.locator('.moments')).not.toContainText('Save failed');
  });

  test('Replay tab: stops keeping a page that is too large, and pauses on one that changes too fast', async () => {
    env = await launch();
    await setSite(env, { keepReplay: true });
    const state = () => env.sw.evaluate(async (app) => {
      const [t] = await chrome.tabs.query({ url: `${app}/*` });
      return ((await chrome.storage.session.get(`kept:${t!.id}`))[`kept:${t!.id}`] as { state?: string } | undefined)?.state;
    }, APP);
    // Over 4 MB of page: its snapshot isn't kept.
    await env.page.evaluate(() => { const d = document.createElement('div'); d.textContent = 'x'.repeat(5 * 1024 * 1024); document.body.append(d); });
    await activate(env);
    await expect.poll(state).toBe('too-large');

    // A normal page that then changes over 300 times a second for 5 seconds: paused.
    await env.page.reload();
    await activate(env);
    await expect.poll(state).toBe('on');
    await env.page.evaluate(() => {
      const els = Array.from({ length: 40 }, () => document.body.appendChild(document.createElement('i')));
      let n = 0;
      setInterval(() => { n++; for (const el of els) el.setAttribute('data-n', String(n)); }, 50);
    });
    // The tester stays active (an idle tester stops the recording first).
    for (let i = 0; i < 40 && (await state()) !== 'busy'; i++) { await env.page.mouse.move(100 + (i % 2) * 50, 300); await env.page.waitForTimeout(250); }
    expect(await state()).toBe('busy');
  });

  test('Replay tab: nothing is recorded while the tester is idle, and their next action starts again from a snapshot', async () => {
    env = await launch();
    await setSite(env, { keepReplay: true });
    await activate(env);
    const kept = () => env.sw.evaluate(async (app) => {
      const [t] = await chrome.tabs.query({ url: `${app}/*` });
      const meta = (await chrome.storage.session.get(`kept:${t!.id}`))[`kept:${t!.id}`] as { pieces?: unknown[]; state?: string } | undefined;
      // Never create the database (the extension does), and close it: an open connection blocks its upgrade.
      const events = await new Promise<number>((resolve) => {
        const req = indexedDB.open('agentic-ui-flows');
        req.onupgradeneeded = () => req.transaction!.abort();
        req.onerror = () => resolve(0);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('kept')) { db.close(); resolve(0); return; }
          const r = db.transaction('kept').objectStore('kept').getAll();
          // Batches are stored packed: count them.
          r.onsuccess = () => { db.close(); resolve(r.result.length); };
        };
      });
      return { pieces: meta?.pieces?.length ?? 0, state: meta?.state, events };
    }, APP);
    await expect.poll(async () => (await kept()).pieces).toBe(1);
    // The page keeps changing by itself; the tester does nothing.
    await env.page.evaluate(() => { const el = document.body.appendChild(document.createElement('b')); let n = 0; setInterval(() => { el.textContent = String(++n); }, 300); });
    await expect.poll(async () => (await kept()).state, { timeout: 10_000 }).toBe('idle');
    await env.page.waitForTimeout(2500);
    const idle = await kept();
    await env.page.waitForTimeout(4000);
    // Idle: no new events stored, and still one piece.
    expect(await kept()).toEqual(idle);
    // The next action starts recording again, with a fresh snapshot: a new piece.
    await env.page.mouse.move(200, 200);
    await env.page.mouse.move(260, 240);
    await expect.poll(async () => (await kept()).state).toBe('on');
    await expect.poll(async () => (await kept()).pieces).toBe(2);
  });

  test('Replay tab: a page with 5 MB of stylesheets is kept, each sheet stored once and compressed', async () => {
    env = await launch();
    await setSite(env, { keepReplay: true });
    // Over the 4 MB snapshot limit when stylesheets were inlined into every snapshot.
    await env.page.evaluate(() => {
      const rules = Array.from({ length: 130_000 }, (_, i) => `.c${i} { margin: ${i % 7}px; color: #${(i * 4099).toString(16).slice(-6).padStart(6, '0')}; }`).join('\n');
      const style = document.createElement('style');
      style.textContent = rules;
      document.head.append(style);
    });
    await activate(env);
    const meta = () => env.sw.evaluate(async (app) => {
      const [t] = await chrome.tabs.query({ url: `${app}/*` });
      return (await chrome.storage.session.get(`kept:${t!.id}`))[`kept:${t!.id}`] as { state: string; pieces: Array<{ bytes: number; stored: number }>; css: Record<string, { bytes: number; stored: number }> } | undefined;
    }, APP);
    await expect.poll(async () => (await meta())?.pieces.length ?? 0).toBe(1);
    const m = (await meta())!;
    expect(m.state).toBe('on');
    const sheets = Object.values(m.css);
    const big = sheets.find((c) => c.bytes > 4 * 1024 * 1024)!;
    expect(big).toBeTruthy();
    // Compressed on disk, and the snapshot itself is small: the sheet goes once, beside it.
    expect(big.stored).toBeLessThan(big.bytes / 4);
    const sheetsSent = sheets.reduce((n, c) => n + c.bytes, 0);
    expect(m.pieces[0]!.bytes - sheetsSent).toBeLessThan(200_000);
  });

  test('Replay tab: a replay made while the toolbar is hidden brings the toolbar back with its form', async () => {
    env = await launch();
    await setSite(env, { keepReplay: true });
    await activate(env);
    const tb = () => toolbar(env.page);
    await tb().locator('[data-action="annotate"]').click();
    await env.page.click('[data-testid="filter-apply"]');
    await tb().locator('[data-action="close"]').click();
    await expect(tb().locator('[data-action="annotate"]')).toHaveCount(0);
    // Still kept with the toolbar hidden.
    await env.page.click('[data-testid="filter-apply"]');
    await env.page.waitForTimeout(3000);

    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    await panel.locator('#tab-replay').click();
    await expect(panel.locator('.moments li', { hasText: 'Clicked' })).toHaveCount(2);
    const pages = env.context.pages().length;
    await panel.locator('[data-action="kept-make"]').click();
    await expect(panel.getByText('Replay made. Add a title in the toolbar on the page and send it.')).toBeVisible();
    // On the page, not in a new tab; and not in annotate mode.
    await env.page.bringToFront();
    await expect(tb().getByRole('heading', { name: /Replay made/ })).toBeVisible();
    await expect(tb().locator('[data-field="flow-title"]')).toBeVisible();
    expect(env.context.pages().length).toBe(pages);
    await expect(tb().locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'false');
    // Watch opens the replay to watch.
    const review = env.context.waitForEvent('page');
    await tb().locator('[data-action="watch-flow"]').click();
    const rp = await review;
    await expect(rp.locator('.rr-player')).toBeVisible();
  });

  test('Replay tab: says how to turn it on for a site that doesn\'t keep its minutes', async () => {
    env = await launch();
    await activate(env);
    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    await panel.locator('#tab-replay').click();
    await expect(panel.getByText('Not kept on localhost:5121')).toBeVisible();
    // It opens the site's settings on the Capture tab, where the switch is.
    const opened = env.context.waitForEvent('page');
    await panel.getByRole('button', { name: 'Open site settings' }).click();
    const opts = await opened;
    await expect(opts).toHaveURL(/options\.html\?site=.*#sites\/http%3A%2F%2Flocalhost%3A5121\/capture$/);
    await expect(opts.getByRole('tab', { name: 'Capture' })).toHaveAttribute('aria-selected', 'true');
    await expect(opts.getByText('Keep the last 3 minutes')).toBeVisible();
    await opts.close();

    // Turned on while the page is open, with no reload: the panel and the page follow at once.
    await setSite(env, { keepReplay: true });
    await expect(panel.getByText('Not kept on localhost:5121')).toHaveCount(0);
    await env.page.bringToFront();
    // Out of annotating, so the click goes to the page.
    await toolbar(env.page).locator('[data-action="annotate"]').click();
    await env.page.click('[data-testid="filter-apply"]');
    await expect(panel.locator('.moments')).toContainText('Clicked', { timeout: 15_000 });
    // And off again: the page stops keeping.
    await setSite(env, { keepReplay: false });
    await expect(panel.getByText('Not kept on localhost:5121')).toBeVisible();
  });

  test('counts the page\'s errors, warnings and failed requests while recording, through a page load', async () => {
    env = await launch(APP, '/', CAN_RECORD());
    await activate(env);
    const tb = () => toolbar(env.page);
    const count = (k: string) => tb().locator(`[data-flow-count="${k}"] .n`);
    // Before recording: not counted.
    await env.page.evaluate(() => console.error('before the recording'));
    await tb().locator('[data-action="flow"]').click();
    await expect(count('error')).toHaveText('0');

    // Vite answers 200 for any path: make this one a 404.
    await env.page.route('**/missing.json*', (r) => r.fulfill({ status: 404, body: '' }));
    await env.page.evaluate(async () => {
      console.error(new TypeError('Cannot read properties of undefined (reading \'total\')'));
      console.warn('Each child in a list should have a unique "key" prop.');
      await fetch('/missing.json?token=secret').catch(() => {});
      await fetch('http://127.0.0.1:1/api/orders').catch(() => {});
    });
    await expect(count('error')).toHaveText('1');
    await expect(count('warning')).toHaveText('1');
    await expect(count('network')).toHaveText('2');
    await expect(tb().locator('[data-flow-count="error"]')).toHaveAttribute('aria-label', '1 error');

    // A page load keeps the counts, and counts what happens on the new page.
    await env.page.reload();
    await expect(count('network')).toHaveText('2');
    await env.page.evaluate(() => { console.error('after the reload'); console.error('after the reload'); });
    await expect(count('error')).toHaveText('3');

    await tb().locator('[data-flow-count="network"]').click();
    const panel = tb().locator('.panel');
    await expect(panel.getByRole('heading', { name: 'Problems while recording' })).toBeVisible();
    await expect(panel.getByText('GET /missing.json 404')).toBeVisible();
    await expect(panel.getByText(/GET http:\/\/127\.0\.0\.1:1\/api\/orders failed/)).toBeVisible();
    await expect(panel.getByText('secret')).toHaveCount(0);
    await panel.getByRole('tab', { name: /Errors/ }).click();
    // The same error twice in a row is one row, counted.
    await expect(panel.locator('.problem-row', { hasText: 'after the reload' }).locator('.times')).toHaveText('×2');
    await expect(panel.getByText(/TypeError: Cannot read properties of undefined/)).toBeVisible();
    await expect(panel.getByText('before the recording')).toHaveCount(0);

    await tb().locator('[data-action="flow"]').click();
    await expect(tb().getByText('While recording: 3 errors, 1 warning, 2 failed requests. They\'re sent with it.')).toBeVisible();
  });

  test('Watch opens the recording, and Discard deletes it', async () => {
    env = await launch(APP, '/', CAN_RECORD());
    await activate(env);
    const tb = () => toolbar(env.page);
    await tb().locator('[data-action="flow"]').click();
    await expect(tb().locator('.clock')).toHaveText('0:02', { timeout: 5000 });
    await tb().locator('[data-action="flow"]').click();
    // No Jira on this site: the form can only be watched or discarded.
    await expect(tb().locator('[data-action="send-flow"]')).toHaveCount(0);

    const review = env.context.waitForEvent('page');
    await tb().locator('[data-action="watch-flow"]').click();
    const p = await review;
    await expect(p.getByRole('heading', { name: 'Flow recorded' })).toBeVisible();
    const video = await p.locator('video').evaluate(async (el: HTMLVideoElement) => {
      if (el.readyState < 1) await new Promise((r) => { el.onloadedmetadata = r; });
      return { width: el.videoWidth, height: el.videoHeight, duration: el.duration };
    });
    // The tab's own size, not scaled up; and a real duration (MP4), so it can be seeked.
    const vp = env.page.viewportSize()!;
    expect(video).toMatchObject({ width: vp.width, height: vp.height });
    expect(Number.isFinite(video.duration) && video.duration > 1).toBe(true);
    await expect(p.getByRole('link', { name: 'Download' })).toHaveAttribute('download', /^flow-.+\.mp4$/);

    // A reload before sending: the form comes back when the toolbar opens.
    await env.page.bringToFront();
    await env.page.reload();
    await activate(env);
    await expect(tb().getByText('You recorded this flow earlier. Send it or discard it.')).toBeVisible();
    await tb().locator('[data-action="discard-flow"]').click();
    await expect(tb().getByText('Recording discarded.')).toBeVisible();
    await p.reload();
    await expect(p.getByRole('heading', { name: 'Flow not found' })).toBeVisible();
  });
  test('several recordings left unsent: the page says how many and Discard all removes them, so none comes back on reload', async () => {
    env = await launch();
    await activate(env);
    // Three finished recordings from this site that were never sent (as piled up from earlier visits).
    // The extension makes its database first (a delete of nothing opens it), so the stores exist.
    const ext = await env.context.newPage();
    await ext.goto(`chrome-extension://${env.id}/options.html`);
    await ext.evaluate(() => chrome.runtime.sendMessage({ type: 'flow-delete', id: 'none' }));
    await ext.close();
    await env.sw.evaluate(async (origin) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open('agentic-ui-flows');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      await new Promise<void>((resolve, reject) => {
        const t = db.transaction('flows', 'readwrite');
        for (let i = 1; i <= 3; i++) {
          t.objectStore('flows').put({ id: `old-${i}`, origin, page: { url: `${origin}/`, title: 'Orders' }, startedAt: Date.now() - i * 60_000, durationMs: 5000, mimeType: '', bytes: 0, width: 1280, height: 720, replay: true, kept: true });
        }
        t.oncomplete = () => resolve();
        t.onerror = () => reject(t.error);
      });
      db.close();
    }, APP);
    const tb = () => toolbar(env.page);
    await env.page.reload();
    await activate(env);
    await expect(tb().getByText('You recorded this flow earlier. Send it or discard it.')).toBeVisible();
    await expect(tb().locator('[data-flow="waiting"]')).toContainText('2 more from earlier are waiting too.');
    await tb().locator('[data-action="discard-all-flows"]').click();
    await expect(tb().getByText('Discarded 3 recordings.')).toBeVisible();
    await env.page.reload();
    await activate(env);
    await expect(tb().locator('[data-action="annotate"]')).toBeVisible();
    await env.page.waitForTimeout(1000);
    await expect(tb().getByText('You recorded this flow earlier. Send it or discard it.')).toHaveCount(0);
  });
});

test.describe('Slack from staging', () => {
  let env: Env;
  test.afterEach(async () => { await env?.context.close(); });

  test('a tester connects a Slack bot, picks a channel, and posts a note with its screenshot in the message', async () => {
    env = await launch();
    await setSite(env, { env: 'staging', handlers: ['clipboard', 'slack'] });
    // A fake Slack, for the service worker's requests too.
    const calls: Array<{ method: string; args: Record<string, string>; auth?: string }> = [];
    let ts = 100;
    await env.context.route(/^https:\/\/(files\.)?slack\.com\//, async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.hostname === 'files.slack.com') return route.fulfill({ status: 200, body: 'OK' });
      const method = url.pathname.replace('/api/', '');
      const args = Object.fromEntries(new URLSearchParams(req.postData() ?? ''));
      calls.push({ method, args, auth: req.headers().authorization });
      const ok = (body: Record<string, unknown>) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, ...body }) });
      switch (method) {
        case 'auth.test': return ok({ user: 'agentic', team: 'Acme' });
        case 'conversations.list': return ok({ channels: [{ id: 'C1', name: 'ui-bugs', is_member: true }, { id: 'C2', name: 'random', is_member: false }] });
        case 'files.getUploadURLExternal': return ok({ upload_url: `https://files.slack.com/upload/v1/F${calls.length}`, file_id: `F${calls.length}` });
        case 'chat.postMessage': return ok({ channel: args.channel, ts: `${++ts}.0001` });
        case 'chat.getPermalink': return ok({ permalink: `https://acme.slack.com/archives/${args.channel}/p${ts}0001` });
        default: return ok({});
      }
    });

    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html#handler-slack`);
    const form = options.locator('#handler-slack');
    // Webhook mode shows only the webhook URL; the bot fields come back with the bot token.
    await form.getByLabel('Connect with').selectOption('Incoming webhook');
    await expect(form.getByLabel('Webhook URL')).toBeVisible();
    await expect(form.getByLabel('Bot token')).toBeHidden();
    await form.getByLabel('Connect with').selectOption('Bot token');
    await expect(form.getByLabel('Webhook URL')).toBeHidden();
    await form.getByLabel('Bot token').fill('xoxb-secret');
    await form.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(form.getByText('Connected as agentic in Acme.')).toBeVisible();
    await expect(form.getByLabel('Channel', { exact: true }).locator('option')).toHaveText(['Choose…', '#ui-bugs']);
    await form.getByLabel('Channel', { exact: true }).selectOption('C1');
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form.getByText('Saved.')).toBeVisible();
    const syncStore = await env.sw.evaluate(() => chrome.storage.sync.get('handler:slack'));
    expect(JSON.stringify(syncStore)).not.toContain('xoxb-secret');
    expect(syncStore['handler:slack']).toMatchObject({ connectWith: 'Bot token', channel: 'C1' });
    await options.close();

    await activate(env);
    await addNote(env.page, '[data-testid="filter-apply"]', 'Make this button full width on mobile');
    await expect.poll(async () => (await stored(env)).length).toBe(1);
    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    await panel.getByRole('button', { name: 'Send to Slack (1)' }).click();
    await expect(panel.getByText('Posted 1 note to Slack.')).toBeVisible();
    await expect(panel.getByRole('link', { name: 'Slack' }).first()).toBeVisible();

    const post = calls.find((c) => c.method === 'chat.postMessage')!;
    expect(post.auth).toBe('Bearer xoxb-secret');
    expect(post.args.channel).toBe('C1');
    // The WebP screenshot was converted to PNG, so it shows in the message.
    expect(calls.find((c) => c.method === 'files.getUploadURLExternal')!.args.filename).toBe('screenshot.png');
    expect(JSON.parse(post.args.blocks!).some((b: { type: string }) => b.type === 'image')).toBe(true);
    const [n] = await stored(env);
    expect(n!.extensions.slack).toMatchObject({ channel: 'C1', ts: '101.0001', inline: true, attachments: 'done' });
    expect(n!.sentTo).toContain('slack');
  });
  test('with an incoming webhook, a note posts as text once and is not offered to Slack again', async () => {
    env = await launch();
    await setSite(env, { env: 'staging', handlers: ['clipboard', 'slack'] });
    const posts: string[] = [];
    await env.context.route(/^https:\/\/hooks\.slack\.com\//, async (route) => {
      const body = route.request().postData() ?? '';
      posts.push(body);
      // An empty payload is how Connect checks the URL.
      return body === '{}' ? route.fulfill({ status: 400, body: 'no_text' }) : route.fulfill({ status: 200, body: 'ok' });
    });
    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html#handler-slack`);
    const form = options.locator('#handler-slack');
    await form.getByLabel('Connect with').selectOption('Incoming webhook');
    await form.getByLabel('Webhook URL').fill('https://hooks.slack.com/services/T1/B1/secret');
    await form.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(form.getByText('The webhook works.')).toBeVisible();
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form.getByText('Saved.')).toBeVisible();
    expect(JSON.stringify(await env.sw.evaluate(() => chrome.storage.sync.get('handler:slack')))).not.toContain('secret');
    await options.close();

    await activate(env);
    await addNote(env.page, '[data-testid="filter-apply"]', 'Make this button full width on mobile');
    await expect.poll(async () => (await stored(env)).length).toBe(1);
    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    await panel.getByRole('button', { name: 'Send to Slack (1)' }).click();
    await expect(panel.getByText('Posted 1 note to Slack.')).toBeVisible();
    await expect(panel.getByRole('button', { name: /Send to Slack/ })).toHaveCount(0);
    const sent = JSON.parse(posts.at(-1)!) as { blocks: Array<{ type: string }> };
    expect(sent.blocks.some((b) => b.type === 'image')).toBe(false);
    const [n] = await stored(env);
    expect(n!.extensions.slack).toMatchObject({ webhook: true });
    expect(n!.sentTo).toContain('slack');
    // Not a draft any more, though there's no message to link to.
    await expect(panel.locator('.chip.filed', { hasText: 'Posted to Slack' }).first()).toBeVisible();
    await expect(panel.getByText(/draft ready to send/i)).toHaveCount(0);
    expect(n!.extensions.filed).toEqual(['slack']);
  });
  test('posts a recorded flow to Slack with the video in the thread, and keeps the recording', async () => {
    env = await launch(APP, '/', CAN_RECORD());
    await setSite(env, { env: 'staging', handlers: ['clipboard', 'slack'] });
    await env.sw.evaluate(async () => {
      await chrome.storage.sync.set({ 'handler:slack': { connectWith: 'Bot token', channel: 'C1' } });
      await chrome.storage.local.set({ 'secret:handler:slack': { token: 'xoxb-secret' } });
    });
    const calls: Array<{ method: string; args: Record<string, string> }> = [];
    const uploads: number[] = [];
    await env.context.route(/^https:\/\/(files\.)?slack\.com\//, async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.hostname === 'files.slack.com') { uploads.push(req.postDataBuffer()?.length ?? 0); return route.fulfill({ status: 200, body: 'OK' }); }
      const method = url.pathname.replace('/api/', '');
      const args = Object.fromEntries(new URLSearchParams(req.postData() ?? ''));
      calls.push({ method, args });
      const ok = (body: Record<string, unknown>) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, ...body }) });
      if (method === 'files.getUploadURLExternal') return ok({ upload_url: `https://files.slack.com/upload/v1/F${calls.length}`, file_id: `F${calls.length}` });
      if (method === 'chat.postMessage') return ok({ channel: args.channel, ts: '200.0001' });
      if (method === 'chat.getPermalink') return ok({ permalink: 'https://acme.slack.com/archives/C1/p2000001' });
      return ok({});
    });
    await activate(env);
    const tb = () => toolbar(env.page);
    const flow = () => tb().locator('[data-action="flow"]');
    await flow().click();
    await expect(tb().locator('.clock')).toHaveText('0:01', { timeout: 5000 });
    await addNote(env.page, '[data-testid="filter-apply"]', 'Apply does nothing');
    await expect(tb().locator('.pin.step')).toHaveText('1');
    await flow().click();
    await expect(tb().getByRole('heading', { name: /Flow recorded/ })).toBeVisible();
    await tb().locator('[data-field="flow-title"]').fill('Filters reset after reload');
    await tb().locator('[data-action="send-flow"]').click();
    await expect(tb().getByText('Posted the flow to Slack with the video.')).toBeVisible();

    const post = calls.find((c) => c.method === 'chat.postMessage')!;
    expect(post.args.blocks).toContain('Recorded flow: Filters reset after reload');
    expect(post.args.blocks).toContain('Apply does nothing');
    const shared = calls.filter((c) => c.method === 'files.completeUploadExternal');
    expect(shared.every((c) => c.args.thread_ts === '200.0001')).toBe(true);
    const titles = shared.flatMap((c) => (JSON.parse(c.args.files!) as Array<{ title: string }>).map((f) => f.title));
    expect(titles[0]).toMatch(/^flow-.*\.mp4$/);
    expect(titles.slice(1)).toEqual(['step-1.webp', 'flow.json']);
    expect(uploads[0]).toBeGreaterThan(5_000);
    // Slack keeps no tracker's copy: the video stays, so the flow can still be filed elsewhere.
    const chunks = await env.sw.evaluate(() => new Promise<number>((resolve) => {
      const req = indexedDB.open('agentic-ui-flows');
      req.onsuccess = () => { const c = req.result.transaction('chunks').objectStore('chunks').count(); c.onsuccess = () => resolve(c.result); };
    }));
    expect(chunks).toBeGreaterThan(0);
    const [step] = await stored(env);
    expect(step).toMatchObject({ flow: { step: 1 }, sentTo: ['slack'], extensions: { links: { slack: 'https://acme.slack.com/archives/C1/p2000001' } } });
  });
});

/** A fake api.github.com through request routing (the service worker's requests too): issues kept in `issues`. */
async function fakeGitHubApi(env: Env) {
  type Issue = { number: number; state: string; state_reason?: string; title: string; body: string; user: { login: string }; assignees: Array<{ login: string }>; labels: Array<{ name: string }> };
  const issues = new Map<number, Issue>();
  const calls: Array<{ method: string; path: string; body: any; auth?: string }> = [];
  let next = 12;
  const view = (i: Issue) => ({ ...i, html_url: `https://github.com/acme/shop/issues/${i.number}` });
  await env.context.route(/^https:\/\/api\.github\.com\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const body = req.postData() ? JSON.parse(req.postData()!) : undefined;
    calls.push({ method: req.method(), path: url.pathname, body, auth: req.headers().authorization });
    const json = (status: number, b: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(b) });
    const p = url.pathname;
    if (p === '/user') return json(200, { login: 'tess' });
    if (p === '/user/repos') return json(200, [{ full_name: 'acme/shop', has_issues: true }, { full_name: 'acme/old', archived: true }]);
    if (p === '/repos/acme/shop/assignees') return json(200, [{ login: 'tess' }, { login: 'ada' }]);
    if (p === '/repos/acme/shop/issues' && req.method() === 'POST') {
      const i: Issue = { number: next++, state: 'open', title: body.title, body: body.body, user: { login: 'tess' }, assignees: (body.assignees ?? []).map((login: string) => ({ login })), labels: body.labels.map((name: string) => ({ name })) };
      issues.set(i.number, i);
      return json(201, view(i));
    }
    if (p === '/repos/acme/shop/issues') return json(200, [...issues.values()].filter((i) => i.state === 'open' && i.labels.some((l) => l.name === url.searchParams.get('labels'))).map(view));
    const m = /^\/repos\/acme\/shop\/issues\/(\d+)(\/assignees|\/events)?$/.exec(p);
    const i = m && issues.get(Number(m[1]));
    if (!i) return json(404, { message: 'Not Found' });
    if (m![2] === '/events') return json(200, i.assignees.map((a, k) => ({ id: k + 1, event: 'assigned', assignee: a })));
    if (m![2] === '/assignees' && req.method() === 'POST') { i.assignees.push(...body.assignees.map((login: string) => ({ login }))); return json(201, view(i)); }
    if (m![2] === '/assignees' && req.method() === 'DELETE') { i.assignees = i.assignees.filter((a) => !body.assignees.includes(a.login)); return json(200, view(i)); }
    if (req.method() === 'PATCH') { Object.assign(i, body); return json(200, view(i)); }
    return json(200, view(i));
  });
  return { issues, calls };
}

test.describe('GitHub from staging', () => {
  let env: Env;
  test.afterEach(async () => { await env?.context.close(); });

  test('a tester sets up GitHub, files a note as an issue, and deleting the note closes the issue', async () => {
    env = await launch();
    await setSite(env, { env: 'staging', handlers: ['clipboard', 'github'] });
    const gh = await fakeGitHubApi(env);

    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html#handler-github`);
    const form = options.locator('#handler-github');
    await form.getByLabel('Fine-grained personal access token').fill('github_pat_secret');
    await form.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(form.getByText('Connected as tess.')).toBeVisible();
    // Archived repositories aren't offered.
    await expect(form.getByLabel('Repository', { exact: true }).locator('option')).toHaveText(['Choose…', 'acme/shop']);
    await form.getByLabel('Repository', { exact: true }).selectOption('acme/shop');
    await form.getByLabel('Default assignee', { exact: true }).selectOption('ada');
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form.getByText('Saved.')).toBeVisible();
    const syncStore = await env.sw.evaluate(() => chrome.storage.sync.get('handler:github'));
    expect(JSON.stringify(syncStore)).not.toContain('github_pat_secret');
    expect(syncStore['handler:github']).toMatchObject({ repo: 'acme/shop', assignee: 'ada' });
    await options.close();

    await activate(env);
    const tb = toolbar(env.page);
    await expect(tb.locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'true');
    await env.page.click('[data-testid="filter-apply"]');
    await expect(tb.locator('[data-field="github-assignee"] option:checked')).toHaveText('Default (ada)');
    await tb.locator('[data-field="github-assignee"]').selectOption('tess');
    await tb.locator('[data-field="github-send-now"]').check();
    await tb.locator('textarea').fill('Make this button full width on mobile');
    await tb.getByRole('button', { name: 'Add note' }).click();
    await expect(tb.locator('.pin-key')).toHaveText('#12');

    const create = gh.calls.find((c) => c.method === 'POST' && c.path === '/repos/acme/shop/issues')!;
    expect(create.auth).toBe('Bearer github_pat_secret');
    expect(create.body).toMatchObject({ labels: ['agentic-ui', 'staging'], assignees: ['tess'] });
    expect(create.body.body).toContain('<summary>Agent context (annotation.json)</summary>');
    const [n] = await stored(env);
    expect(n!.extensions.github).toEqual({ repo: 'acme/shop', number: 12, url: 'https://github.com/acme/shop/issues/12' });

    // GitHub issues can't be deleted: the prompt offers to close it.
    await tb.locator('.pin').first().click();
    await tb.getByRole('button', { name: 'More actions' }).click();
    await tb.getByRole('menuitem', { name: 'Delete note' }).click();
    const confirm = tb.getByRole('alertdialog', { name: 'Delete note' });
    await expect(confirm).toContainText('Also close #12 in GitHub?');
    await expect(confirm).toContainText('can be reopened');
    await confirm.getByRole('button', { name: 'Delete note and close #12' }).click();
    await expect(tb.locator('.toast')).toContainText('Closed #12 as not planned.');
    await expect.poll(async () => (await stored(env)).length).toBe(0);
    expect(gh.issues.get(12)).toMatchObject({ state: 'closed', state_reason: 'not_planned' });
  });

  test('a teammate picks a free GitHub issue from its pin and releases it from the side panel', async () => {
    env = await launch();
    await setSite(env, { env: 'staging', handlers: ['clipboard', 'github'] });
    const gh = await fakeGitHubApi(env);
    await env.sw.evaluate(async () => {
      await chrome.storage.sync.set({ 'handler:github': { repo: 'acme/shop', labels: 'agentic-ui', perBatch: false } });
      await chrome.storage.local.set({ 'secret:handler:github': { token: 'github_pat_secret' } });
    });
    const annotation = {
      schemaVersion: 1, id: 'free-1', createdAt: '2026-11-13T10:00:00.000Z', comment: 'Comment free-1', status: 'draft',
      page: { url: `${APP}/`, title: 'Fixture', viewport: { width: 1280, height: 720, dpr: 1 }, colorScheme: 'light' },
      target: { kind: 'element', elements: [{ selector: '[data-testid="filter-apply"]', tag: 'button', rect: { x: 0, y: 0, width: 1, height: 1 }, anchors: { testId: 'filter-apply', text: 'Apply filters' } }] },
    };
    gh.issues.set(40, { number: 40, state: 'open', title: 'x', body: `<details>\n<summary>Agent context (annotation.json)</summary>\n\n\`\`\`json\n${JSON.stringify(annotation)}\n\`\`\`\n\n</details>`, user: { login: 'ada' }, assignees: [], labels: [{ name: 'agentic-ui' }] });

    await activate(env);
    const tb = toolbar(env.page);
    await expect(tb.locator('.pin.team')).toHaveCount(1);
    await tb.locator('.pin.team').click();
    const card = tb.locator('.popover');
    await card.getByRole('button', { name: 'Pick' }).click();
    await expect(tb.getByText('You picked #40.')).toBeVisible();
    expect(gh.issues.get(40)!.assignees).toEqual([{ login: 'tess' }]);
    await card.getByRole('button', { name: 'Close' }).click();

    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    await panel.getByRole('tab', { name: 'Team' }).click();
    const row = panel.locator('.team-note[data-key="#40"]');
    await expect(row.getByText('Picked by you')).toBeVisible();
    await row.getByRole('button', { name: 'Release' }).click();
    await expect(panel.getByText('You released #40. Anyone on the team can pick it now.')).toBeVisible();
    expect(gh.issues.get(40)!.assignees).toEqual([]);
  });
});

/** A fake self-managed GitLab at gitlab.acme.com through request routing: issues kept in `issues`. */
async function fakeGitLabApi(env: Env) {
  type Issue = { iid: number; state: string; title: string; description: string; author: { id: number; username: string; name: string }; assignees: Array<{ id: number; username: string; name: string }>; labels: string[] };
  const issues = new Map<number, Issue>();
  const calls: Array<{ method: string; path: string; body: any; token?: string }> = [];
  const people = [{ id: 7, username: 'tess', name: 'Tess' }, { id: 8, username: 'ada', name: 'Ada' }];
  let next = 12;
  let uploads = 0;
  const P = '/api/v4/projects/web%2Fshop';
  const view = (i: Issue) => ({ ...i, web_url: `https://gitlab.acme.com/web/shop/-/issues/${i.iid}` });
  await env.context.route(/^https:\/\/gitlab\.acme\.com\/api\/v4\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const multipart = /multipart/.test(req.headers()['content-type'] ?? '');
    const body = req.postData() && !multipart ? JSON.parse(req.postData()!) : undefined;
    // Chromium can report the encoded path either way.
    const p = url.pathname.replace('/web/shop', '/web%2Fshop');
    calls.push({ method: req.method(), path: p, body, token: req.headers()['private-token'] });
    const json = (status: number, b: unknown) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(b) });
    if (p === '/api/v4/user') return json(200, people[0]);
    if (p === '/api/v4/projects') return json(200, [{ path_with_namespace: 'web/shop', issues_enabled: true }, { path_with_namespace: 'web/old', archived: true }]);
    if (p === `${P}/members/all`) return json(200, people.map((u) => ({ ...u, state: 'active' })));
    if (p === `${P}/uploads`) { const n = ++uploads; return json(201, { url: `/uploads/h${n}/screenshot.png`, markdown: `![screenshot.png](/uploads/h${n}/screenshot.png)` }); }
    if (p === `${P}/issues` && req.method() === 'POST') {
      const i: Issue = { iid: next++, state: 'opened', title: body.title, description: body.description, author: people[0]!, assignees: people.filter((u) => (body.assignee_ids ?? []).includes(u.id)), labels: String(body.labels).split(',') };
      issues.set(i.iid, i);
      return json(201, view(i));
    }
    if (p === `${P}/issues`) return json(200, [...issues.values()].filter((i) => i.state === 'opened' && i.labels.includes(url.searchParams.get('labels')!)).map(view));
    const m = new RegExp(`^${P.replace('%', '%')}/issues/(\\d+)$`).exec(p);
    const i = m && issues.get(Number(m[1]));
    if (!i) return json(404, { message: '404 Not Found' });
    if (req.method() === 'PUT') {
      if (body.state_event === 'close') i.state = 'closed';
      if (body.assignee_ids) i.assignees = people.filter((u) => body.assignee_ids.includes(u.id));
    }
    return json(200, view(i));
  });
  return { issues, calls };
}

test.describe('GitLab from staging', () => {
  let env: Env;
  test.afterEach(async () => { await env?.context.close(); });

  test('a tester sets up a self-managed GitLab, files a note with its screenshot, and deleting the note closes the issue', async () => {
    env = await launch();
    await setSite(env, { env: 'staging', handlers: ['clipboard', 'gitlab'] });
    const gl = await fakeGitLabApi(env);

    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html#handler-gitlab`);
    const form = options.locator('#handler-gitlab');
    await form.getByLabel('GitLab URL').fill('https://gitlab.acme.com');
    await form.getByLabel('Access token').fill('glpat-secret');
    await form.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(form.getByText('Connected to gitlab.acme.com as @tess.')).toBeVisible();
    await expect(form.getByLabel('Project', { exact: true }).locator('option')).toHaveText(['Choose…', 'web/shop']);
    await form.getByLabel('Project', { exact: true }).selectOption('web/shop');
    await form.getByLabel('Default assignee', { exact: true }).selectOption('8');
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form.getByText('Saved.')).toBeVisible();
    const syncStore = await env.sw.evaluate(() => chrome.storage.sync.get('handler:gitlab'));
    expect(JSON.stringify(syncStore)).not.toContain('glpat-secret');
    await options.close();

    await activate(env);
    const tb = toolbar(env.page);
    await expect(tb.locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'true');
    await env.page.click('[data-testid="filter-apply"]');
    await expect(tb.locator('[data-field="gitlab-assignee"] option:checked')).toHaveText('Default (Ada (@ada))');
    await tb.locator('[data-field="gitlab-send-now"]').check();
    await tb.locator('textarea').fill('Make this button full width on mobile');
    await tb.getByRole('button', { name: 'Add note' }).click();
    await expect(tb.locator('.pin-key')).toHaveText('#12');

    const create = gl.calls.find((c) => c.method === 'POST' && c.path.endsWith('/issues'))!;
    expect(create.token).toBe('glpat-secret');
    expect(create.body).toMatchObject({ labels: 'agentic-ui,staging', assignee_ids: [8] });
    expect(create.body.description).toContain('![screenshot.png](/uploads/h1/screenshot.png)');
    const [n] = await stored(env);
    expect(n!.extensions.gitlab).toEqual({ project: 'web/shop', iid: 12, url: 'https://gitlab.acme.com/web/shop/-/issues/12' });

    await tb.locator('.pin').first().click();
    await tb.getByRole('button', { name: 'More actions' }).click();
    await tb.getByRole('menuitem', { name: 'Delete note' }).click();
    const confirm = tb.getByRole('alertdialog', { name: 'Delete note' });
    await expect(confirm).toContainText('Also close #12 in GitLab?');
    await confirm.getByRole('button', { name: 'Delete note and close #12' }).click();
    await expect(tb.locator('.toast')).toContainText('Closed #12 in GitLab.');
    await expect.poll(async () => (await stored(env)).length).toBe(0);
    expect(gl.issues.get(12)!.state).toBe('closed');
  });
});

/** A fake Linear (GraphQL and its upload storage) through request routing: issues kept in `issues`. */
async function fakeLinearApi(env: Env) {
  type Issue = { id: string; identifier: string; url: string; description: string; state: { name: string; type: string }; assignee: { id: string; name: string } | null; creator: { id: string; name: string }; team: { id: string }; labelIds: string[] };
  const TEAM = '11111111-1111-1111-1111-111111111111';
  const states = [{ id: 's1', name: 'Todo', type: 'unstarted', position: 1 }, { id: 's2', name: 'In Progress', type: 'started', position: 2 }, { id: 's3', name: 'Canceled', type: 'canceled', position: 3 }];
  const people = [{ id: 'u-tess', name: 'Tess' }, { id: 'u-ada', name: 'Ada' }];
  const issues = new Map<string, Issue>();
  const ops: Array<{ op: string; variables: any; auth?: string }> = [];
  const puts: string[] = [];
  let next = 12;
  await env.context.route(/^https:\/\/storage\.googleapis\.com\//, async (route) => { puts.push(route.request().url()); await route.fulfill({ status: 200 }); });
  await env.context.route('https://api.linear.app/graphql', async (route) => {
    const req = route.request();
    const { query, variables } = JSON.parse(req.postData()!);
    const op = /\{\s*(\w+)/.exec(query.replace(/^\s*(query|mutation)[^{]*/, ''))![1]!;
    ops.push({ op, variables, auth: req.headers().authorization });
    const data = (d: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: d }) });
    const find = (id: string) => [...issues.values()].find((i) => i.id === id || i.identifier === id);
    switch (op) {
      case 'viewer': return data({ viewer: people[0], organization: { name: 'Acme' } });
      case 'teams': return data({ teams: { nodes: [{ id: TEAM, name: 'Engineering', key: 'ENG' }] } });
      case 'team': return data({ team: { states: { nodes: states }, members: { nodes: people }, projects: { nodes: [{ id: 'p1', name: 'Web' }] } } });
      case 'project': return data({ project: { teams: { nodes: [{ id: TEAM }] } } });
      case 'issueLabels': return data({ issueLabels: { nodes: [] } });
      case 'issueLabelCreate': return data({ issueLabelCreate: { success: true, issueLabel: { id: `l-${variables.input.name}` } } });
      case 'fileUpload': return data({ fileUpload: { success: true, uploadFile: { uploadUrl: `https://storage.googleapis.com/up/${variables.filename}`, assetUrl: `https://uploads.linear.app/a/${variables.filename}`, headers: [] } } });
      case 'issueCreate': {
        const n = next++;
        const i: Issue = { id: `i-${n}`, identifier: `ENG-${n}`, url: `https://linear.app/acme/issue/ENG-${n}/x`, description: variables.input.description, state: { name: 'Todo', type: 'unstarted' }, assignee: people.find((u) => u.id === variables.input.assigneeId) ?? null, creator: people[0]!, team: { id: TEAM }, labelIds: variables.input.labelIds };
        issues.set(i.id, i);
        return data({ issueCreate: { success: true, issue: i } });
      }
      case 'issues': return data({ issues: { nodes: [...issues.values()].filter((i) => !['completed', 'canceled'].includes(i.state.type)), pageInfo: { hasNextPage: false, endCursor: null } } });
      case 'issue': return data({ issue: find(variables.id) ?? null });
      case 'issueUpdate': {
        const i = find(variables.id)!;
        if ('assigneeId' in variables.input) i.assignee = people.find((u) => u.id === variables.input.assigneeId) ?? null;
        if (variables.input.stateId) { const s = states.find((x) => x.id === variables.input.stateId)!; i.state = { name: s.name, type: s.type }; }
        return data({ issueUpdate: { success: true } });
      }
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ errors: [{ message: `unknown ${op}` }] }) });
  });
  return { issues, ops, puts, TEAM };
}

test.describe('Linear from staging', () => {
  let env: Env;
  test.afterEach(async () => { await env?.context.close(); });

  test('a tester sets up Linear, files a note with its screenshot, and deleting the note cancels the issue', async () => {
    env = await launch();
    await setSite(env, { env: 'staging', handlers: ['clipboard', 'linear'] });
    const ln = await fakeLinearApi(env);

    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html#handler-linear`);
    const form = options.locator('#handler-linear');
    await form.getByLabel('Personal API key').fill('lin_api_secret');
    await form.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(form.getByText('Connected to Acme as Tess.')).toBeVisible();
    await form.getByLabel('Team', { exact: true }).selectOption(ln.TEAM);
    await form.getByLabel('Project', { exact: true }).selectOption('p1');
    await form.getByLabel('Default assignee', { exact: true }).selectOption('u-ada');
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form.getByText('Saved.')).toBeVisible();
    expect(JSON.stringify(await env.sw.evaluate(() => chrome.storage.sync.get('handler:linear')))).not.toContain('lin_api_secret');
    await options.close();

    await activate(env);
    const tb = toolbar(env.page);
    await expect(tb.locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'true');
    await env.page.click('[data-testid="filter-apply"]');
    await expect(tb.locator('[data-field="linear-assignee"] option:checked')).toHaveText('Default (Ada)');
    await tb.locator('[data-field="linear-send-now"]').check();
    await tb.locator('textarea').fill('Make this button full width on mobile');
    await tb.getByRole('button', { name: 'Add note' }).click();
    await expect(tb.locator('.pin-key')).toHaveText('ENG-12');

    const create = ln.ops.find((o) => o.op === 'issueCreate')!;
    expect(create.auth).toBe('lin_api_secret');
    expect(create.variables.input).toMatchObject({ teamId: ln.TEAM, projectId: 'p1', assigneeId: 'u-ada', labelIds: ['l-agentic-ui', 'l-staging'] });
    expect(create.variables.input.description).toContain('![screenshot.webp](https://uploads.linear.app/a/screenshot.webp)');
    expect(ln.puts).toEqual(['https://storage.googleapis.com/up/screenshot.webp']);
    const [n] = await stored(env);
    expect(n!.extensions.linear).toEqual({ id: 'i-12', identifier: 'ENG-12', url: 'https://linear.app/acme/issue/ENG-12/x' });

    await tb.locator('.pin').first().click();
    await tb.getByRole('button', { name: 'More actions' }).click();
    await tb.getByRole('menuitem', { name: 'Delete note' }).click();
    const confirm = tb.getByRole('alertdialog', { name: 'Delete note' });
    await expect(confirm).toContainText('Also close ENG-12 in Linear?');
    await confirm.getByRole('button', { name: 'Delete note and close ENG-12' }).click();
    await expect(tb.locator('.toast')).toContainText('Canceled ENG-12 in Linear.');
    expect(ln.issues.get('i-12')!.state.type).toBe('canceled');
  });

  test('a teammate picks a free Linear issue from its pin, which moves it to In Progress', async () => {
    env = await launch();
    await setSite(env, { env: 'staging', handlers: ['clipboard', 'linear'] });
    const ln = await fakeLinearApi(env);
    await env.sw.evaluate(async (team) => {
      await chrome.storage.sync.set({ 'handler:linear': { team, labels: 'agentic-ui', perBatch: false } });
      await chrome.storage.local.set({ 'secret:handler:linear': { apiKey: 'lin_api_secret' } });
    }, ln.TEAM);
    const annotation = {
      schemaVersion: 1, id: 'free-1', createdAt: '2026-11-13T10:00:00.000Z', comment: 'Comment free-1', status: 'draft',
      page: { url: `${APP}/`, title: 'Fixture', viewport: { width: 1280, height: 720, dpr: 1 }, colorScheme: 'light' },
      target: { kind: 'element', elements: [{ selector: '[data-testid="filter-apply"]', tag: 'button', rect: { x: 0, y: 0, width: 1, height: 1 }, anchors: { testId: 'filter-apply', text: 'Apply filters' } }] },
    };
    ln.issues.set('i-40', { id: 'i-40', identifier: 'ENG-40', url: 'https://linear.app/acme/issue/ENG-40/x', description: `### Agent context (annotation.json)\n\n\`\`\`json\n${JSON.stringify(annotation)}\n\`\`\``, state: { name: 'Todo', type: 'unstarted' }, assignee: null, creator: { id: 'u-ada', name: 'Ada' }, team: { id: ln.TEAM }, labelIds: [] });

    await activate(env);
    const tb = toolbar(env.page);
    await expect(tb.locator('.pin.team')).toHaveCount(1);
    await tb.locator('.pin.team').click();
    await tb.locator('.popover').getByRole('button', { name: 'Pick' }).click();
    await expect(tb.getByText('You picked ENG-40. It\'s In Progress now.')).toBeVisible();
    expect(ln.issues.get('i-40')).toMatchObject({ assignee: { id: 'u-tess' }, state: { name: 'In Progress' } });
  });
});

/** A fake ClickUp REST API through request routing: tasks kept in `tasks`; the token's user is Tess. */
async function fakeClickUpApi(env: Env) {
  type User = { id: number; username: string };
  type Task = { id: string; name: string; markdown_description: string; status: { status: string; type: string }; assignees: User[]; creator: User; list: { id: string }; tags: string[]; files: string[]; comments: string[] };
  const TESS: User = { id: 1, username: 'Tess' };
  const ADA: User = { id: 2, username: 'Ada' };
  const statuses = [
    { status: 'to do', type: 'open', orderindex: 0 }, { status: 'in progress', type: 'custom', orderindex: 1 },
    { status: 'in review', type: 'custom', orderindex: 2 }, { status: 'complete', type: 'done', orderindex: 3 }, { status: 'closed', type: 'closed', orderindex: 4 },
  ];
  const tasks = new Map<string, Task>();
  const calls: Array<{ method: string; path: string; body: any; auth?: string }> = [];
  let next = 12;
  const view = (t: Task) => ({ ...t, url: `https://app.clickup.com/t/${t.id}` });
  await env.context.route(/^https:\/\/api\.clickup\.com\/api\/v2\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.replace('/api/v2', '');
    const method = req.method();
    const multipart = (req.headers()['content-type'] ?? '').startsWith('multipart/');
    const body = multipart ? null : req.postData() ? JSON.parse(req.postData()!) : undefined;
    calls.push({ method, path: path + url.search, body, auth: req.headers().authorization });
    const json = (d: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(d) });
    let m: RegExpExecArray | null;
    if (path === '/user') return json({ user: TESS });
    if (path === '/team') return json({ teams: [{ id: 'W1', name: 'Acme' }] });
    if (path === '/team/W1/space') return json({ spaces: [{ id: 'S1', name: 'Product' }] });
    if (path === '/space/S1/folder') return json({ folders: [{ name: 'Web', lists: [{ id: 'L1', name: 'Bugs' }] }] });
    if (path === '/space/S1/list') return json({ lists: [] });
    if (path === '/list/L1/member') return json({ members: [TESS, ADA] });
    if (path === '/list/L1') return json({ id: 'L1', statuses });
    if (path === '/list/L1/task' && method === 'POST') {
      const id = `86x${next++}`;
      tasks.set(id, { id, name: body.name, markdown_description: body.markdown_content, status: { status: 'to do', type: 'open' }, assignees: [TESS, ADA].filter((u) => (body.assignees ?? []).includes(u.id)), creator: TESS, list: { id: 'L1' }, tags: body.tags, files: [], comments: [] });
      return json(view(tasks.get(id)!));
    }
    if (path === '/list/L1/task') return json({ tasks: [...tasks.values()].filter((t) => t.status.type !== 'closed' && t.tags.includes(url.searchParams.get('tags[]')!)).map(view), last_page: true });
    if ((m = /^\/task\/([^/]+)$/.exec(path))) {
      const t = tasks.get(m[1]!);
      if (!t) return json({ err: 'Task not found', ECODE: 'ITEM_013' }, 404);
      if (method === 'PUT') {
        if (body.status) { const s = statuses.find((x) => x.status === body.status)!; t.status = { status: s.status, type: s.type }; }
        if (body.assignees) {
          t.assignees = t.assignees.filter((u) => !body.assignees.rem.includes(u.id));
          for (const id of body.assignees.add) t.assignees.push([TESS, ADA].find((u) => u.id === id)!);
        }
      }
      return json(view(t));
    }
    if ((m = /^\/task\/([^/]+)\/attachment$/.exec(path))) {
      tasks.get(m[1]!)!.files.push(/filename="([^"]+)"/.exec(req.postDataBuffer()!.toString('latin1'))![1]!);
      return json({ id: 'a1', url: 'https://t.clickup-attachments.com/a1' });
    }
    if ((m = /^\/task\/([^/]+)\/comment$/.exec(path))) { tasks.get(m[1]!)!.comments.push(body.comment_text); return json({ id: 'c1' }); }
    return json({ err: `unknown ${method} ${path}` }, 404);
  });
  return { tasks, calls, TESS, ADA };
}

test.describe('ClickUp from staging', () => {
  let env: Env;
  test.afterEach(async () => { await env?.context.close(); });

  test('a tester sets up ClickUp, files a note with its screenshot attached, and deleting the note closes the task', async () => {
    env = await launch();
    await setSite(env, { env: 'staging', destination: 'clickup', agent: false });
    const cu = await fakeClickUpApi(env);

    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html#handler-clickup`);
    const form = options.locator('#handler-clickup');
    await form.getByLabel('Personal API token').fill('pk_secret');
    await form.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(form.getByText('Connected to ClickUp as Tess.')).toBeVisible();
    await form.getByLabel('Workspace', { exact: true }).selectOption('W1');
    await form.getByLabel('Space', { exact: true }).selectOption('S1');
    await form.getByLabel('List', { exact: true }).selectOption({ label: 'Web › Bugs' });
    await form.getByLabel('Default assignee', { exact: true }).selectOption('2');
    await form.getByRole('button', { name: 'Save' }).click();
    await expect(form.getByText('Saved.')).toBeVisible();
    expect(JSON.stringify(await env.sw.evaluate(() => chrome.storage.sync.get('handler:clickup')))).not.toContain('pk_secret');
    await options.close();

    await activate(env);
    const tb = toolbar(env.page);
    await env.page.click('[data-testid="filter-apply"]');
    await expect(tb.locator('[data-field="clickup-assignee"] option:checked')).toHaveText('Default (Ada)');
    await tb.locator('[data-field="clickup-send-now"]').check();
    await tb.locator('textarea').fill('Make this button full width on mobile');
    await tb.getByRole('button', { name: 'Add note' }).click();
    await expect(tb.locator('.pin-key')).toHaveText('86x12');

    const create = cu.calls.find((c) => c.method === 'POST' && c.path === '/list/L1/task')!;
    expect(create.auth).toBe('pk_secret');
    expect(create.body).toMatchObject({ assignees: [2], tags: ['agentic-ui', 'staging'] });
    expect(create.body.markdown_content).toContain('### Agent context (annotation.json)');
    expect(cu.tasks.get('86x12')!.files).toEqual(['screenshot.webp', 'annotation.json']);
    const [n] = await stored(env);
    expect(n!.extensions.clickup).toEqual({ id: '86x12', url: 'https://app.clickup.com/t/86x12' });

    await tb.locator('.pin').first().click();
    await tb.getByRole('button', { name: 'More actions' }).click();
    await tb.getByRole('menuitem', { name: 'Delete note' }).click();
    const confirm = tb.getByRole('alertdialog', { name: 'Delete note' });
    await expect(confirm).toContainText('Also close 86x12 in ClickUp?');
    await confirm.getByRole('button', { name: 'Delete note and close 86x12' }).click();
    await expect(tb.locator('.toast')).toContainText('Closed 86x12 in ClickUp.');
    expect(cu.tasks.get('86x12')!.status.type).toBe('closed');
  });

  test('a teammate picks a free ClickUp task from its pin, and the reporter marks a deployed one fixed', async () => {
    env = await launch();
    await setSite(env, { env: 'staging', destination: 'clickup', agent: false });
    const cu = await fakeClickUpApi(env);
    await env.sw.evaluate(async () => {
      await chrome.storage.sync.set({ 'handler:clickup': { list: 'L1', tags: 'agentic-ui', perBatch: false } });
      await chrome.storage.local.set({ 'secret:handler:clickup': { token: 'pk_secret' } });
    });
    const annotation = (id: string, testId: string, text: string) => ({
      schemaVersion: 1, id, createdAt: '2026-12-02T10:00:00.000Z', comment: `Comment ${id}`, status: 'draft',
      page: { url: `${APP}/`, title: 'Fixture', viewport: { width: 1280, height: 720, dpr: 1 }, colorScheme: 'light' },
      target: { kind: 'element', elements: [{ selector: `[data-testid="${testId}"]`, tag: 'button', rect: { x: 0, y: 0, width: 1, height: 1 }, anchors: { testId, text } }] },
    });
    const desc = (a: unknown) => `### Agent context (annotation.json)\n\n\`\`\`json\n${JSON.stringify(a)}\n\`\`\``;
    const task = (id: string, a: unknown, status: { status: string; type: string }, assignees: Array<{ id: number; username: string }>, creator: { id: number; username: string }) =>
      cu.tasks.set(id, { id, name: id, markdown_description: desc(a), status, assignees, creator, list: { id: 'L1' }, tags: ['agentic-ui'], files: [], comments: [] });
    task('86x40', annotation('free-1', 'filter-apply', 'Apply filters'), { status: 'to do', type: 'open' }, [], cu.ADA);
    task('86x41', annotation('mine-1', 'title', 'Orders'), { status: 'in review', type: 'custom' }, [cu.ADA], cu.TESS);

    await activate(env);
    const tb = toolbar(env.page);
    await expect(tb.locator('.pin.team')).toHaveCount(2);
    await tb.locator('.pin.team', { hasText: '86x40' }).click();
    await tb.locator('.popover').getByRole('button', { name: 'Pick' }).click();
    await expect(tb.getByText('You picked 86x40.')).toBeVisible();
    expect(cu.tasks.get('86x40')!.assignees.map((u) => u.id)).toEqual([1]);
    await tb.locator('.popover').getByRole('button', { name: 'Close' }).click();

    const review = tb.locator('.pin.team', { hasText: '86x41' });
    await expect(review).toHaveClass(/review/);
    await review.click();
    const card = tb.locator('.popover');
    await card.getByRole('button', { name: 'More actions' }).click();
    await card.getByRole('menuitem', { name: 'Fixed', exact: true }).click();
    await expect(tb.getByText('86x41 is complete.')).toBeVisible();
    expect(cu.tasks.get('86x41')!.status).toEqual({ status: 'complete', type: 'done' });
  });
});

test.describe('Onboarding tours', () => {
  let env: Env;
  test.afterEach(async () => { await env?.context.close(); });

  /** Tests start with every tour seen; these clear that, as a new user would have it. */
  const freshUser = (e: Env) => e.sw.evaluate(() => chrome.storage.local.set({ 'agentic-ui:tours': [] }));
  /** Next, then waits for the next step to show (steps may open a page first). */
  const nextStep = async (card: ReturnType<Page['locator']>) => {
    const before = await card.locator('.tour-step').textContent();
    await card.locator('[data-tour="next"]').click();
    await expect(card.locator('.tour-step')).not.toHaveText(before!);
  };
  /** Steps on until the step titled `title`. */
  const stepTo = async (card: ReturnType<Page['locator']>, title: string) => {
    while ((await card.locator('h2').textContent()) !== title) await nextStep(card);
  };
  const seen = (e: Env) => e.sw.evaluate(async () => (await chrome.storage.local.get('agentic-ui:tours'))['agentic-ui:tours'] as string[]);

  test('the toolbar tour walks the bar, then turns Annotate on; the note card has its own tour', async () => {
    env = await launch();
    await freshUser(env);
    await activate(env);
    const tb = toolbar(env.page);
    const card = tb.locator('.tour-card');
    await expect(card).toContainText('Welcome to Agentic UI');
    // Annotate steps aside while the tour shows.
    await expect(tb.locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'false');
    await nextStep(card);
    await expect(card.locator('h2')).toHaveText('Annotate');
    // The arrow keys step through too.
    await env.page.keyboard.press('ArrowRight');
    await expect(card.locator('h2')).toHaveText('Record a flow');
    const titles: string[] = [];
    let sawSettingsPanel = false;
    while (!(await card.locator('[data-tour="done"]').count())) {
      titles.push((await card.locator('h2').textContent())!);
      if (titles.at(-1) === 'Toolbar settings') sawSettingsPanel = await tb.locator('[data-action="take-tour"]').isVisible();
      await nextStep(card);
    }
    expect(titles).toContain('Your notes');
    expect(titles).toContain('Toolbar settings');
    expect(titles).toContain('What a flow records');
    // The tour opens the settings panel to show what's in it.
    expect(sawSettingsPanel).toBe(true);
    await expect(card.locator('h2')).toHaveText('Leave your first note');
    await expect(card.getByRole('button', { name: 'Next: side panel' })).toBeVisible();
    await card.getByRole('button', { name: 'Start annotating' }).click();
    await expect(card).toHaveCount(0);
    await expect(tb.locator('[data-action="annotate"]')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => seen(env)).toContain('toolbar');

    // The first note's card: its own short tour, then the comment box has the focus.
    await env.page.click('[data-testid="filter-apply"]');
    await expect(card.locator('h2')).toHaveText('Say what should change');
    await env.page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    await expect(tb.locator('.popover textarea')).toBeFocused();
    await expect.poll(() => seen(env)).toContain('note');

    // Once seen, it doesn't come back; the toolbar's settings start it again.
    await tb.locator('[data-action="settings"]').click();
    await tb.locator('[data-action="take-tour"]').click();
    await expect(card).toContainText('Welcome to Agentic UI');
    await card.getByRole('button', { name: 'Skip tour' }).click();
    await expect(card).toHaveCount(0);
  });

  test('the side panel and settings have tours, and Get started can show them all again', async () => {
    env = await launch();
    await freshUser(env);
    const panel = await env.context.newPage();
    await panel.setViewportSize({ width: 380, height: 800 });
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    const card = (p: Page) => p.locator('.tour-card');
    await expect(card(panel)).toContainText('All your notes, in one place');
    await card(panel).getByRole('button', { name: 'Next', exact: true }).click();
    await expect(card(panel).locator('h2')).toHaveText('Notes');
    // It opens each tab in turn.
    for (const [title, tabId] of [['Team', 'tab-team'], ['Replay', 'tab-replay']] as const) {
      await stepTo(card(panel), title);
      await expect(panel.locator(`#${tabId}`)).toHaveAttribute('aria-selected', 'true');
    }
    await card(panel).getByRole('button', { name: 'Skip tour' }).click();
    // Back on the tab it started on.
    await expect(panel.locator('#tab-notes')).toHaveAttribute('aria-selected', 'true');
    await expect(card(panel)).toHaveCount(0);
    await expect.poll(() => seen(env)).toContain('panel');
    await panel.reload();
    await expect(panel.locator('#tab-notes')).toBeVisible();
    await expect(card(panel)).toHaveCount(0);
    await panel.getByRole('button', { name: 'Take the tour' }).click();
    await expect(card(panel)).toContainText('All your notes, in one place');

    // Get started: the overview, without the settings tour on top of it.
    const options = await env.context.newPage();
    await options.goto(`chrome-extension://${env.id}/options.html#welcome`);
    await expect(options.getByRole('heading', { name: 'Get started' })).toBeVisible();
    await expect(options.locator('[data-feature]')).toHaveCount(6);
    await expect(card(options)).toHaveCount(0);
    await expect(options.getByRole('button', { name: 'Take the tour' })).toBeVisible();
    await options.getByRole('button', { name: 'Tour the settings' }).click();
    await expect(card(options).locator('h2')).toHaveText('Settings, page by page');
    await nextStep(card(options));
    await expect(card(options).locator('h2')).toHaveText('Sites');
    await expect(options.locator('#sites')).toBeVisible();
    // On to a site's page, tab by tab, then the other sections.
    await stepTo(card(options), 'A site\'s page');
    await stepTo(card(options), 'Where notes go');
    await expect(options.locator('#site-tab-destination')).toHaveAttribute('aria-selected', 'true');
    await expect(options.locator('#site-panel-destination')).toBeVisible();
    await stepTo(card(options), 'Ticket fields');
    await expect(options.locator('#improve')).toBeVisible();
    // Back goes back a page too.
    await card(options).getByRole('button', { name: 'Back' }).click();
    await expect(card(options).locator('h2')).toHaveText('Details in tickets');
    await expect(options.locator('#details')).toBeVisible();
    await options.keyboard.press('Escape');
    // The page it started on.
    await expect(options.getByRole('heading', { name: 'Get started' })).toBeVisible();
    await expect(card(options)).toHaveCount(0);
    await expect.poll(() => seen(env)).toContain('settings');

    await options.getByRole('button', { name: 'Show all tours again' }).click();
    await expect.poll(() => seen(env)).toEqual([]);
    // A hash change doesn't reload the page: open settings afresh, as a new visit would.
    await options.goto(`chrome-extension://${env.id}/options.html#sites`);
    await options.reload();
    await expect(card(options).locator('h2')).toHaveText('Settings, page by page');
    await options.keyboard.press('Escape');
    // The corner button starts it again.
    await options.getByRole('button', { name: 'Take the tour' }).click();
    await expect(card(options).locator('h2')).toHaveText('Settings, page by page');
  });

  test('the side panel\'s tour ends by going on to the settings tour', async () => {
    env = await launch();
    await freshUser(env);
    const panel = await env.context.newPage();
    await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
    const card = panel.locator('.tour-card');
    await expect(card).toContainText('All your notes, in one place');
    while (!(await card.locator('[data-tour="done"]').count())) await nextStep(card);
    const opened = env.context.waitForEvent('page');
    await card.getByRole('button', { name: 'Next: settings' }).click();
    const options = await opened;
    await expect(options.locator('.tour-card h2')).toHaveText('Settings, page by page');
    expect(new URL(options.url()).search).toBe('');
  });
});


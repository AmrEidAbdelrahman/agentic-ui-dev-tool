import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Annotation } from '@agentic-ui/core';
import { createMcpServer, DaemonClient, ensureConfig, readConfig, savePaired, startDaemon, type Daemon, type PairedClient } from '../src/index.js';

const TOKEN = 'test-token-0123456789abcdef';
const EXT = 'abcdefghijklmnopabcdefghijklmnop';
const EXT_ORIGIN = `chrome-extension://${EXT}`;
const open: Daemon[] = [];
afterEach(async () => { await Promise.all(open.splice(0).map((d) => d.close())); });
const tmp = () => mkdtempSync(path.join(tmpdir(), 'agentic-ui-'));

async function daemon(root = tmp(), paired: PairedClient[] = []) {
  const saved: PairedClient[][] = [];
  const d = await startDaemon({ root, port: 0, token: TOKEN, paired, savePaired: (p) => saved.push(p) });
  open.push(d);
  return { root, d, saved };
}

function raw(d: Daemon, opts: { method?: string; path: string; origin?: string; body?: unknown; token?: string | null }): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { host: `127.0.0.1:${d.port}` };
    if (opts.origin) headers.origin = opts.origin;
    if (opts.token !== null) headers['x-agentic-ui-token'] = opts.token ?? TOKEN;
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    const req = request({ host: '127.0.0.1', port: d.port, method: opts.method ?? 'GET', path: opts.path, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data && data[0] === '{' ? JSON.parse(data) : data }));
      if (res.headers['content-type'] === 'text/event-stream') { req.destroy(); resolve({ status: res.statusCode ?? 0, body: '' }); }
    });
    req.on('error', (e) => (e.message.includes('socket hang up') ? undefined : reject(e)));
    if (opts.body !== undefined) req.write(JSON.stringify(opts.body));
    req.end();
  });
}

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function annotation(id: string, screenshot = true): Annotation {
  return {
    schemaVersion: 1, id, createdAt: '2026-11-12T00:00:00.000Z', comment: 'Bigger', status: 'draft',
    page: { url: 'http://localhost:5173/', title: 'App', viewport: { width: 800, height: 600, dpr: 1 }, colorScheme: 'light' },
    target: { kind: 'element', elements: [{ selector: 'button', tag: 'button', rect: { x: 0, y: 0, width: 1, height: 1 }, anchors: { text: 'Go' } }] },
    ...(screenshot ? { screenshot: { dataUrl: `data:image/png;base64,${PNG_1PX}`, rect: { x: 1, y: 2, width: 3, height: 4 } } } : {}),
  };
}

describe('pairing', () => {
  it('pairs an extension with a one-time code and accepts its token only from its origin', async () => {
    const { d, saved } = await daemon();
    // Browsers can't start pairing.
    expect((await raw(d, { method: 'POST', path: '/pair/start', origin: 'http://localhost:5173' })).status).toBe(403);
    const start = await raw(d, { method: 'POST', path: '/pair/start' });
    expect(start.body.code).toMatch(new RegExp(`^${d.port}-\\d{6}$`));

    // Unpaired extension: refused for normal calls.
    expect((await raw(d, { path: '/health', origin: EXT_ORIGIN, token: 'x' })).status).toBe(403);

    const done = await raw(d, { method: 'POST', path: '/pair/complete', origin: EXT_ORIGIN, token: null, body: { code: start.body.code } });
    expect(done.status).toBe(200);
    expect(done.body.token).toHaveLength(48);
    expect(saved.at(-1)).toEqual([expect.objectContaining({ id: EXT, token: done.body.token })]);

    // The code works once.
    expect((await raw(d, { method: 'POST', path: '/pair/complete', origin: EXT_ORIGIN, token: null, body: { code: start.body.code } })).status).toBe(410);

    expect((await raw(d, { path: '/health', origin: EXT_ORIGIN, token: done.body.token })).status).toBe(200);
    expect((await raw(d, { path: '/health', origin: EXT_ORIGIN, token: TOKEN })).status).toBe(401); // main token isn't the extension's
    // Chrome sends no Origin on an extension's GET, so a paired token without Origin is accepted...
    expect((await raw(d, { path: '/health', token: done.body.token })).status).toBe(200);
    // ...but never from a web page.
    expect((await raw(d, { path: '/health', origin: 'http://localhost:5173', token: done.body.token })).status).toBe(401);
    expect((await raw(d, { path: '/health', origin: 'chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', token: done.body.token })).status).toBe(403);
  });

  it('drops the code after five wrong attempts, and rejects non-extension origins', async () => {
    const { d } = await daemon();
    const { body } = await raw(d, { method: 'POST', path: '/pair/start' });
    expect((await raw(d, { method: 'POST', path: '/pair/complete', origin: 'http://localhost:5173', token: null, body: { code: body.code } })).status).toBe(403);
    for (let i = 0; i < 5; i++) {
      expect((await raw(d, { method: 'POST', path: '/pair/complete', origin: EXT_ORIGIN, token: null, body: { code: '000000-000000' } })).status).toBe(401);
    }
    expect((await raw(d, { method: 'POST', path: '/pair/complete', origin: EXT_ORIGIN, token: null, body: { code: body.code } })).status).toBe(410);
  });

  it('loads paired extensions from local.json', async () => {
    const root = tmp();
    await ensureConfig(root);
    savePaired(root, [{ id: EXT, token: 'p'.repeat(48), createdAt: 'now' }]);
    const config = readConfig(root)!;
    expect(config.paired).toHaveLength(1);
    const d = await startDaemon({ root, port: 0, token: config.token, paired: config.paired });
    open.push(d);
    expect((await raw(d, { path: '/health', origin: EXT_ORIGIN, token: 'p'.repeat(48) })).status).toBe(200);
  });
});

describe('stream tokens', () => {
  it('opens /events from any page with a short-lived token, and nothing else', async () => {
    const { d } = await daemon(tmp(), [{ id: EXT, token: 'p'.repeat(48), createdAt: 'now' }]);
    const { body } = await raw(d, { method: 'POST', path: '/stream-token', origin: EXT_ORIGIN, token: 'p'.repeat(48) });
    const url = new URL(body.url);
    const t = url.searchParams.get('token')!;
    expect((await raw(d, { path: `/events?token=${t}`, origin: 'https://app.test', token: null })).status).toBe(200);
    expect((await raw(d, { path: `/annotations?token=${t}`, origin: 'http://localhost:5173', token: null })).status).toBe(401);
    expect((await raw(d, { path: '/events?token=nope', origin: 'https://app.test', token: null })).status).toBe(403);
  });
});

describe('screenshots', () => {
  it('saves screenshots as files, keeps only the path, and returns the image over MCP', async () => {
    const { root, d } = await daemon();
    const res = await raw(d, { method: 'POST', path: '/annotations', body: { annotations: [annotation('s1'), annotation('s2', false)] } });
    expect(res.body.accepted).toBe(2);
    const stored = JSON.parse(readFileSync(path.join(root, '.agentic-ui/annotations.json'), 'utf8')).annotations as Annotation[];
    const s1 = stored.find((a) => a.id === 's1')!;
    expect(s1.screenshot).toBeUndefined();
    expect(s1.extensions).toEqual({ bridge: { screenshot: { file: '.agentic-ui/screenshots/s1.png', rect: { x: 1, y: 2, width: 3, height: 4 } } } });
    expect(existsSync(path.join(root, '.agentic-ui/screenshots/s1.png'))).toBe(true);

    const server = createMcpServer(new DaemonClient(root, { port: d.port, token: TOKEN }, () => {}));
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 't', version: '0' });
    await Promise.all([server.connect(a), client.connect(b)]);
    const r = (await client.callTool({ name: 'get_annotation', arguments: { id: 's1' } })) as { content: Array<{ type: string; mimeType?: string; data?: string }> };
    expect(r.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png', data: PNG_1PX });
    const r2 = (await client.callTool({ name: 'get_annotation', arguments: { id: 's2' } })) as { content: unknown[] };
    expect(r2.content).toHaveLength(1);
    await client.close();
  });
});

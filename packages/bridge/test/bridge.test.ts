import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { flowNote, toMarkdown, type Annotation } from '@agentic-ui/core';
import { BRIDGE_API, bridgePaths, BridgeSession, createCursorServer, createMcpServer, CURSOR_MAX_WAIT_SECONDS, INBOX_HEADING, DaemonClient, DEFAULT_DRIVER, DRIVERS, ensureConfig, findDriver, findRoot, startChannel, startDaemon, toolLabel, createPullServer, type Daemon } from '../src/index.js';
import { runSetup, withTomlServer } from '../src/setup.js';

const TOKEN = 'test-token-0123456789abcdef';
const open: Daemon[] = [];
afterEach(async () => { await Promise.all(open.splice(0).map((d) => d.close())); });

const tmp = () => mkdtempSync(path.join(tmpdir(), 'agentic-ui-'));

async function daemon(root = tmp(), extra: { origins?: string[] } = {}) {
  const d = await startDaemon({ root, port: 0, token: TOKEN, ...extra });
  open.push(d);
  return { root, d };
}

interface RawResponse { status: number; headers: Record<string, string | string[] | undefined>; body: any }

/** node:http instead of fetch, so tests can send any Host and Origin. */
function raw(d: Daemon, opts: { method?: string; path: string; headers?: Record<string, string>; body?: unknown; token?: string | null }): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { host: `127.0.0.1:${d.port}`, ...opts.headers };
    if (opts.token !== null) headers['x-agentic-ui-token'] = opts.token ?? TOKEN;
    if (opts.body !== undefined) headers['content-type'] = 'application/json';
    const req = request({ host: '127.0.0.1', port: d.port, method: opts.method ?? 'GET', path: opts.path, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data ? JSON.parse(data) : undefined }));
    });
    req.on('error', reject);
    if (opts.body !== undefined) req.write(JSON.stringify(opts.body));
    req.end();
  });
}

function annotation(id: string, root: string, comment = 'Make it bigger'): Annotation {
  return {
    schemaVersion: 1, id, createdAt: '2026-11-07T00:00:00.000Z', comment, status: 'draft', sentTo: [],
    page: { url: 'http://localhost:5173/orders', title: 'Orders', viewport: { width: 390, height: 844, dpr: 3 }, colorScheme: 'light' },
    target: {
      kind: 'element',
      elements: [{
        selector: '[data-testid="apply"]', tag: 'button', rect: { x: 0, y: 0, width: 10, height: 10 }, anchors: { text: 'Apply' },
        component: {
          framework: 'react', name: 'Button', hierarchy: ['FilterPanel', 'Button'],
          source: { file: path.join(root, 'src/ui/Button.tsx'), line: 8 },
          callSite: { file: 'src/FilterPanel.tsx', line: 42 },
        },
      }],
    },
  };
}

const send = (d: Daemon, list: unknown[]) => raw(d, { method: 'POST', path: '/annotations', body: { annotations: list } });

describe('config', () => {
  it('creates a self-ignoring config once and finds the root from subfolders', async () => {
    const root = tmp();
    const c = await ensureConfig(root);
    expect(c.port).toBeGreaterThanOrEqual(47000);
    expect(c.token).toMatch(/^[0-9a-f]{48}$/);
    expect(readFileSync(path.join(root, '.agentic-ui/.gitignore'), 'utf8')).toContain('*');
    expect(await ensureConfig(root)).toEqual(c);
    mkdirSync(path.join(root, 'apps/web/src'), { recursive: true });
    expect(findRoot(path.join(root, 'apps/web/src'))).toBe(root);
  });

  it('never looks above the git root, so a config in a parent folder (say, home) doesn\'t take over a project', async () => {
    const home = tmp();
    await ensureConfig(home);
    const project = path.join(home, 'code/shop');
    mkdirSync(path.join(project, '.git'), { recursive: true });
    mkdirSync(path.join(project, 'apps/web/src'), { recursive: true });
    expect(findRoot(path.join(project, 'apps/web/src'))).toBe(project);
    // A config inside the repository, below its root, still counts.
    await ensureConfig(path.join(project, 'apps/web'));
    expect(findRoot(path.join(project, 'apps/web/src'))).toBe(path.join(project, 'apps/web'));
  });
});

describe('upgrades', () => {
  it('a newer MCP server replaces an older daemon still running for the project', async () => {
    const root = tmp();
    const config = await ensureConfig(root);
    // An old daemon: answers /health without an API level, and records its pid like the real one.
    const { spawn } = await import('node:child_process');
    const old = spawn(process.execPath, ['-e', `
      require('node:http').createServer((q, s) => { s.setHeader('content-type', 'application/json'); s.end(JSON.stringify({ ok: true, project: 'p', version: '0.0.0' })); })
        .listen(${config.port}, '127.0.0.1', () => require('node:fs').writeFileSync(${JSON.stringify(bridgePaths(root).pid)}, String(process.pid)));
      process.on('SIGTERM', () => process.exit(0));
    `], { stdio: 'ignore' });
    const exited = new Promise((r) => old.once('exit', r));
    try {
      const client = new DaemonClient(root, config, () => {
        void startDaemon({ root, ...config }).then((d) => open.push(d));
      });
      for (let i = 0; i < 50 && (await client.api()) === null; i++) await new Promise((r) => setTimeout(r, 50));
      expect(await client.api()).toBe(1);
      await client.ensureRunning();
      await exited;
      expect(await client.api()).toBe(BRIDGE_API);
      expect((await client.call<{ entries: unknown[] }>('GET', '/feed')).entries).toEqual([]);
    } finally {
      old.kill();
    }
  });
});

describe('security', () => {
  it('requires the token', async () => {
    const { d } = await daemon();
    expect((await raw(d, { path: '/health', token: null })).status).toBe(401);
    expect((await raw(d, { path: '/health', token: 'wrong-token-0123456789abcd' })).status).toBe(401);
    expect((await raw(d, { path: '/health' })).body).toMatchObject({ ok: true });
  });

  it('rejects other Host headers (DNS rebinding)', async () => {
    const { d } = await daemon();
    expect((await raw(d, { path: '/health', headers: { host: `evil.example:${d.port}` } })).status).toBe(403);
    expect((await raw(d, { path: '/health', headers: { host: `localhost:${d.port}` } })).status).toBe(200);
  });

  it('accepts localhost origins only, and never echoes a refused origin', async () => {
    const { d } = await daemon();
    const evil = await raw(d, { path: '/health', headers: { origin: 'https://evil.example' } });
    expect(evil.status).toBe(403);
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    const local = await raw(d, { path: '/health', headers: { origin: 'http://localhost:5173' } });
    expect(local.status).toBe(200);
    expect(local.headers['access-control-allow-origin']).toBe('http://localhost:5173');
  });

  it('honours an explicit origin list', async () => {
    const { d } = await daemon(undefined, { origins: ['http://localhost:3000'] });
    expect((await raw(d, { path: '/health', headers: { origin: 'http://localhost:5173' } })).status).toBe(403);
    expect((await raw(d, { path: '/health', headers: { origin: 'http://localhost:3000' } })).status).toBe(200);
  });

  it('answers CORS and Private Network Access preflights without a token', async () => {
    const { d } = await daemon();
    const res = await raw(d, {
      method: 'OPTIONS', path: '/annotations', token: null,
      headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'POST', 'access-control-request-private-network': 'true' },
    });
    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-private-network']).toBe('true');
    expect(res.headers['access-control-allow-headers']).toContain('x-agentic-ui-token');
  });
});

describe('annotations', () => {
  it('stores sent annotations as pending, with project-relative paths, and survives a restart', async () => {
    const { root, d } = await daemon();
    expect((await send(d, [annotation('a1', root)])).body).toEqual({ ok: true, accepted: 1 });
    expect((await send(d, [annotation('a1', root)])).body.accepted).toBe(0); // duplicates ignored

    const { body } = await raw(d, { path: '/annotations/a1' });
    expect(body.annotation.status).toBe('pending');
    expect(body.annotation.target.elements[0].component.source.file).toBe('src/ui/Button.tsx');
    expect(body.annotation.target.elements[0].component.callSite.file).toBe('src/FilterPanel.tsx');

    await raw(d, { method: 'POST', path: '/annotations/a1/status', body: { status: 'resolved', reply: 'Done' } });
    await d.close();
    open.splice(open.indexOf(d), 1);
    const { d: again } = await daemon(root);
    expect((await raw(again, { path: '/annotations?ids=a1,missing' })).body.updates).toEqual([{ id: 'a1', status: 'resolved', reply: 'Done', ask: null, thread: [expect.objectContaining({ from: 'agent', text: 'Done' })] }]);
  });

  it('validates input', async () => {
    const { root, d } = await daemon();
    expect((await send(d, [{ id: 'x' }])).status).toBe(400);
    expect((await raw(d, { method: 'POST', path: '/annotations', body: 'nope' })).status).toBe(400);
    await send(d, [annotation('a1', root)]);
    expect((await raw(d, { method: 'POST', path: '/annotations/a1/status', body: { status: 'draft' } })).status).toBe(400);
    expect((await raw(d, { method: 'POST', path: '/annotations/zz/status', body: { status: 'resolved' } })).status).toBe(404);
    expect((await raw(d, { path: '/nope' })).status).toBe(404);
  });

  it('lists by status', async () => {
    const { root, d } = await daemon();
    await send(d, [annotation('a1', root), annotation('a2', root)]);
    await raw(d, { method: 'POST', path: '/annotations/a2/status', body: { status: 'dismissed', reply: 'Not a bug' } });
    const { body } = await raw(d, { path: '/annotations?status=pending,acknowledged' });
    expect(body.annotations.map((a: Annotation) => a.id)).toEqual(['a1']);
  });
});

describe('live updates', () => {
  /** Reads an SSE stream until `until` matches, then disconnects. */
  function readEvents(d: Daemon, until: RegExp, headers: Record<string, string> = {}): { done: Promise<string>; ready: Promise<void> } {
    let ready!: () => void;
    const readyP = new Promise<void>((r) => (ready = r));
    const done = new Promise<string>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: d.port, path: `/events?token=${TOKEN}`, headers: { host: `127.0.0.1:${d.port}`, ...headers } }, (res) => {
        let data = '';
        res.on('data', (c) => {
          data += c;
          if (data.includes('retry:')) ready();
          if (until.test(data)) { req.destroy(); resolve(data); }
        });
      });
      req.on('error', (e) => { if (!/socket hang up|aborted/.test(e.message)) reject(e); });
      req.end();
    });
    return { done, ready: readyP };
  }

  it('pushes status changes over SSE and replays missed ones after Last-Event-ID', async () => {
    const { root, d } = await daemon();
    await send(d, [annotation('a1', root)]);
    const live = readEvents(d, /event: status\ndata: [^\n]*"resolved"/);
    await live.ready;
    await raw(d, { method: 'POST', path: '/annotations/a1/status', body: { status: 'acknowledged' } });
    await raw(d, { method: 'POST', path: '/annotations/a1/status', body: { status: 'resolved', reply: 'Done' } });
    const text = await live.done;
    const first = Number(text.match(/id: (\d+)\nevent: status\ndata: \{"id":"a1","status":"acknowledged"\}/)![1]);
    expect(first).toBeGreaterThan(Date.now() - 60_000); // clock-based, so it grows across restarts

    const replay = readEvents(d, /event: status\ndata: [^\n]*"resolved"/, { 'last-event-id': String(first) });
    const replayed = await replay.done;
    expect(replayed).not.toContain('"acknowledged"');
    const resolvedId = Number(replayed.match(/id: (\d+)\nevent: status\ndata: \{"id":"a1","status":"resolved","reply":"Done","thread":\[\{[^\n]*"from":"agent","text":"Done"/)![1]);
    expect(resolvedId).toBeGreaterThan(first);
    // The side panel's session feed shares the stream, as its own event type.
    expect(replayed).toMatch(/event: feed\ndata: \{"entry":\{[^\n]*"kind":"status"[^\n]*"status":"resolved"/);
  });

  it('watch returns new annotations as they arrive, or nothing on timeout', async () => {
    const { root, d } = await daemon();
    const waiting = raw(d, { path: '/watch?timeout=10' });
    await new Promise((r) => setTimeout(r, 100));
    await send(d, [annotation('a1', root)]);
    expect((await waiting).body.annotations.map((a: Annotation) => a.id)).toEqual(['a1']);
    const started = Date.now();
    expect((await raw(d, { path: '/watch?timeout=1' })).body.annotations).toEqual([]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
  });

  it('watch with a cursor returns what arrived between calls', async () => {
    const { root, d } = await daemon();
    const first = raw(d, { path: '/watch?timeout=10' });
    await new Promise((r) => setTimeout(r, 100));
    await send(d, [annotation('a1', root)]);
    const { cursor } = (await first).body;
    expect(typeof cursor).toBe('number');
    // Sent while nobody was watching: a cursor-less watch would miss it.
    await send(d, [annotation('a2', root), annotation('a3', root)]);
    const next = (await raw(d, { path: `/watch?timeout=10&after=${cursor}` })).body;
    expect(next.annotations.map((a: Annotation) => a.id)).toEqual(['a2', 'a3']);
    expect((await raw(d, { path: `/watch?timeout=1&after=${next.cursor}` })).body.annotations).toEqual([]);
  });

  it('lets only the first session acknowledge an annotation', async () => {
    const { root, d } = await daemon();
    await send(d, [annotation('a1', root)]);
    const ack = (session: string) => raw(d, { method: 'POST', path: '/annotations/a1/status', body: { status: 'acknowledged', session } });
    expect((await ack('one')).status).toBe(200);
    expect((await ack('one')).status).toBe(200);
    const taken = await ack('two');
    expect(taken.status).toBe(409);
    expect(taken.body.error).toContain('another Claude Code session');
    // A session that hears about it late can't pick up a finished annotation.
    expect((await raw(d, { method: 'POST', path: '/annotations/a1/status', body: { status: 'resolved', reply: 'Done', session: 'one' } })).status).toBe(200);
    const late = await ack('two');
    expect(late.status).toBe(409);
    expect(late.body.error).toBe('this annotation is already resolved: Done');
    // Without a session (older MCP servers), acknowledging works as before.
    expect((await raw(d, { method: 'POST', path: '/annotations/a1/status', body: { status: 'acknowledged' } })).status).toBe(200);
  });
});

describe('recorded flows', () => {
  const video = (d: Daemon, id: string, body: Buffer, type = 'video/webm') => new Promise<RawResponse>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: d.port, method: 'POST', path: `/flows/${id}/video`, headers: { host: `127.0.0.1:${d.port}`, 'x-agentic-ui-token': TOKEN, 'content-type': type } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data ? JSON.parse(data) : undefined }));
    });
    req.on('error', reject);
    req.end(body);
  });

  it('saves a flow\'s video in the project and answers its path', async () => {
    const { root, d } = await daemon();
    const r = await video(d, 'rec-1', Buffer.from('webm bytes'));
    expect(r.status).toBe(200);
    expect(r.body.file).toBe('.agentic-ui/flows/flow-rec-1.webm');
    expect(readFileSync(path.join(root, r.body.file), 'utf8')).toBe('webm bytes');
    expect(BRIDGE_API).toBeGreaterThanOrEqual(5);
  });

  it('refuses other types, empty bodies and odd IDs', async () => {
    const { d } = await daemon();
    expect((await video(d, 'rec-1', Buffer.from('x'), 'text/html')).status).toBe(415);
    expect((await video(d, 'rec-1', Buffer.alloc(0))).status).toBe(400);
    expect((await video(d, '..%2Fx', Buffer.from('x'))).status).toBe(404);
  });

  it('lists a flow and its steps so Claude can tell them apart', async () => {
    const { root, d } = await daemon();
    const step = { ...annotation('s1', root, 'Total is wrong here'), flow: { id: 'rec-1', step: 1, t: 4000 } };
    const flow = flowNote({
      id: 'rec-1', title: 'Checkout total wrong', description: 'Added two items', page: { url: 'http://localhost:5173/cart', title: 'Cart' },
      startedAt: '2026-11-14T10:00:00.000Z', durationMs: 65_000, size: { width: 1280, height: 720 }, steps: [step],
      events: [{ t: 5000, kind: 'error', message: 'TypeError: price is undefined', source: 'cart.js:42', count: 1 }], counts: { error: 1, warning: 0, network: 0 },
      video: '.agentic-ui/flows/flow-rec-1.webm',
    });
    expect((await send(d, [step, flow])).body.accepted).toBe(2);
    const md = toMarkdown(d.store.list(['pending']));
    expect(md).toContain('Recorded flow\nID: flow-rec-1');
    expect(md).toContain('Checkout total wrong');
    expect(md).toContain('0:05 · Error: TypeError: price is undefined (cart.js:42)');
    expect(md).toContain('1. 0:04 · ');
    expect(md).toContain('(annotation s1)');
    expect(md).toContain('Video: .agentic-ui/flows/flow-rec-1.webm');
    expect(md).toContain('Flow step: 1 of recorded flow flow-rec-1, 0:04 into the recording');
    expect(md).not.toContain('Area: ');
  });
});

describe('resolve-frames', () => {
  it('maps Server Component frames through source maps inside the project only', async () => {
    const { root, d } = await daemon();
    const chunkDir = path.join(root, '.next/server/chunks');
    mkdirSync(chunkDir, { recursive: true });
    mkdirSync(path.join(root, 'app/orders'), { recursive: true });
    const chunk = path.join(chunkDir, 'page.js');
    writeFileSync(chunk, '// compiled\n');
    // Line 2 of the chunk maps to line 3, column 9 of app/orders/page.tsx.
    writeFileSync(`${chunk}.map`, JSON.stringify({ version: 3, sources: [pathToFileURL(path.join(root, 'app/orders/page.tsx')).href], mappings: ';AAEQ' }));
    const frame = (file: string, line = 2) => ({ url: `about://React/Server/${pathToFileURL(file).href}?3`, line, column: 1 });

    const outside = path.join(tmp(), 'page.js');
    writeFileSync(outside, '');
    writeFileSync(`${outside}.map`, readFileSync(`${chunk}.map`));
    const { body } = await raw(d, {
      method: 'POST', path: '/resolve-frames',
      body: { frames: [frame(chunk), frame(outside), { url: 'http://localhost/x.js', line: 1, column: 1 }, frame(path.join(chunkDir, 'missing.js'))] },
    });
    expect(body.locations).toEqual([{ file: 'app/orders/page.tsx', line: 3, column: 9 }, null, null, null]);
  });
});

describe('agent drivers', () => {
  it('are found by name, with Claude Code as the default', () => {
    expect(DEFAULT_DRIVER.name).toBe('claude-code');
    expect(findDriver('claude-code')).toBe(DEFAULT_DRIVER);
    expect(findDriver('nope')).toBeUndefined();
    expect(new Set(DRIVERS.map((d) => d.name)).size).toBe(DRIVERS.length);
  });

  it('a session works the notes for any driver, and the feed shows which agent it is', async () => {
    const { root, d } = await daemon();
    const session = new BridgeSession(new DaemonClient(root, { port: d.port, token: TOKEN }, () => {}), 'x1', 'Other Agent');
    await session.hello('other 1.0');
    await send(d, [annotation('n1', root)]);
    expect((await session.pending()).map((a) => a.id)).toEqual(['n1']);
    await session.setStatus('n1', 'resolved', 'Made it bigger');
    expect((await session.get('n1')).status).toBe('resolved');
    expect((await raw(d, { path: '/feed' })).body.sessions).toEqual([expect.objectContaining({ id: 'x1', client: 'other 1.0', agent: 'Other Agent', connected: true })]);
    await session.close();
    expect((await raw(d, { path: '/feed' })).body.sessions[0].connected).toBe(false);
  });

  it('has a pull driver for every other agent, each with its own label', () => {
    expect(DRIVERS.map((d) => [d.name, d.label, d.capabilities.push])).toEqual([
      ['claude-code', 'Claude Code', true], ['cursor', 'Cursor', false], ['codex', 'Codex', false], ['grok', 'Grok', false],
      ['gemini', 'Gemini CLI', false], ['copilot', 'Copilot', false], ['mcp', 'Coding agent', false],
    ]);
  });

  it('names a generic MCP client after its handshake', async () => {
    const { root, d } = await daemon();
    const server = createPullServer(new BridgeSession(new DaemonClient(root, { port: d.port, token: TOKEN }, () => {}), 'g1', 'Coding agent'), { labelFromClient: true });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), new Client({ name: 'windsurf-mcp-client', version: '2' }).connect(b)]);
    const feed = async () => (await raw(d, { path: '/feed' })).body;
    for (let i = 0; i < 50 && (await feed()).sessions.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect((await feed()).sessions).toEqual([expect.objectContaining({ id: 'g1', agent: 'Windsurf', client: 'windsurf-mcp-client 2' })]);
  });
});

describe('setup for other agents', () => {
  const home = () => tmp();
  const bundle = (dir: string) => { const f = path.join(dir, 'bridge.mjs'); writeFileSync(f, '#!/usr/bin/env node\n// bridge v1\n'); return f; };

  it('copies the bundle to ~/.agentic-ui/bin and adds Codex to its user config, keeping the rest', () => {
    const h = home();
    mkdirSync(path.join(h, '.codex'));
    writeFileSync(path.join(h, '.codex/config.toml'), 'model = "gpt-5"\n\n# mine\n[mcp_servers.other]\ncommand = "x"\n');
    const r = runSetup('codex', { root: tmp(), running: bundle(tmp()), bundled: true, home: h });
    const bin = path.join(h, '.agentic-ui/bin/bridge.mjs');
    expect(r).toMatchObject({ action: 'updated', bridge: { file: bin, copied: true } });
    expect(readFileSync(bin, 'utf8')).toContain('bridge v1');
    const toml = readFileSync(path.join(h, '.codex/config.toml'), 'utf8');
    expect(toml).toBe(`model = "gpt-5"\n\n# mine\n[mcp_servers.other]\ncommand = "x"\n\n[mcp_servers.agentic-ui]\ncommand = "node"\nargs = [${JSON.stringify(bin)}, "mcp", "--agent", "codex"]\nstartup_timeout_sec = 20\n`);
    // Again: nothing changes.
    expect(runSetup('codex', { root: tmp(), running: bin, bundled: true, home: h })).toMatchObject({ action: 'unchanged', bridge: { copied: false } });
  });

  it('replaces its own TOML table, sub-tables included, and leaves the tables after it', () => {
    const before = '[mcp_servers.agentic-ui]\ncommand = "old"\n[mcp_servers.agentic-ui.env]\nX = "1"\n\n[profiles.fast]\nmodel = "m"\n';
    expect(withTomlServer(before, { command: 'node', args: ['b', 'mcp'] })).toBe('[mcp_servers.agentic-ui]\ncommand = "node"\nargs = ["b", "mcp"]\n\n[profiles.fast]\nmodel = "m"\n');
  });

  it('writes Grok and Gemini to their user settings', () => {
    const h = home();
    runSetup('grok', { root: tmp(), running: bundle(tmp()), bundled: true, home: h });
    expect(readFileSync(path.join(h, '.grok/config.toml'), 'utf8')).toContain('args = [');
    writeFileSync(path.join(h, 'x'), '');
    mkdirSync(path.join(h, '.gemini'));
    writeFileSync(path.join(h, '.gemini/settings.json'), JSON.stringify({ theme: 'dark', mcpServers: { other: { command: 'y' } } }));
    runSetup('gemini', { root: tmp(), running: path.join(h, '.agentic-ui/bin/bridge.mjs'), bundled: true, home: h });
    const g = JSON.parse(readFileSync(path.join(h, '.gemini/settings.json'), 'utf8'));
    expect(g.theme).toBe('dark');
    expect(Object.keys(g.mcpServers)).toEqual(['other', 'agentic-ui']);
    expect(g.mcpServers['agentic-ui'].args.slice(1)).toEqual(['mcp', '--agent', 'gemini']);
  });

  it('gives editors a project file with ${userHome} and ${workspaceFolder}, so teammates can share it', () => {
    const root = tmp();
    runSetup('cursor', { root, running: bundle(tmp()), bundled: true, home: home() });
    expect(JSON.parse(readFileSync(path.join(root, '.cursor/mcp.json'), 'utf8')).mcpServers['agentic-ui']).toEqual({
      command: 'node', args: ['${userHome}/.agentic-ui/bin/bridge.mjs', 'mcp', '--agent', 'cursor', '--root', '${workspaceFolder}'],
    });
    runSetup('copilot', { root, running: bundle(tmp()), bundled: true, home: home() });
    expect(JSON.parse(readFileSync(path.join(root, '.vscode/mcp.json'), 'utf8')).servers['agentic-ui']).toMatchObject({ type: 'stdio', command: 'node' });
  });

  it('points at the monorepo build as it is, and refuses agents it doesn\'t know', () => {
    const root = tmp();
    const running = path.join(tmp(), 'dist/cli.js');
    const r = runSetup('cursor', { root, running, bundled: false, home: home() });
    expect(r.bridge).toEqual({ file: running, copied: false });
    expect(r.target.args[0]).toBe(running);
    expect(() => runSetup('claude-code', { root, running, bundled: false })).toThrow(/plugin/);
    expect(() => runSetup('cursor', { root: (() => { const d = tmp(); mkdirSync(path.join(d, '.cursor')); writeFileSync(path.join(d, '.cursor/mcp.json'), '{ // nope'); return d; })(), running, bundled: false, home: home() })).toThrow(/isn't valid JSON/);
  });
});

describe('Cursor driver', () => {
  async function connectCursor(d: Daemon, root: string, id: string) {
    const server = createCursorServer(new BridgeSession(new DaemonClient(root, { port: d.port, token: TOKEN }, () => {}), id, 'Cursor'));
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'cursor-test', version: '1' });
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown> = {}) =>
      ((await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }> }).content.map((c) => c.text);
    return { client, call };
  }

  it('is no channel, and keeps its waits under Cursor\'s tool timeout', async () => {
    const { root, d } = await daemon();
    const { client } = await connectCursor(d, root, 'c1');
    expect(client.getServerCapabilities()?.experimental).toBeUndefined();
    const watch = (await client.listTools()).tools.find((t) => t.name === 'watch')!;
    expect((watch.inputSchema.properties as Record<string, { maximum?: number }>).timeout_seconds!.maximum).toBe(CURSOR_MAX_WAIT_SECONDS);
  });

  it('hands the developer\'s messages and follow-ups to the agent at the end of its next tool result', async () => {
    const { root, d } = await daemon();
    const { call } = await connectCursor(d, root, 'c1');
    const feed = async () => (await raw(d, { path: '/feed' })).body;
    for (let i = 0; i < 50 && (await feed()).sessions.length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect((await feed()).sessions).toEqual([expect.objectContaining({ id: 'c1', agent: 'Cursor', client: 'cursor-test 1', connected: true })]);

    await send(d, [annotation('n1', root)]);
    await call('resolve', { id: 'n1', summary: 'Bigger' });
    await raw(d, { method: 'POST', path: '/messages', body: { text: 'Also check dark mode' } });
    await raw(d, { method: 'POST', path: '/annotations/n1/followups', body: { text: 'Still too small' } });

    const result = await call('list_pending');
    expect(result[0]).toContain('n1');
    expect(result.at(-1)).toContain(INBOX_HEADING);
    expect(result.at(-1)).toContain('Also check dark mode');
    expect(result.at(-1)).toContain('follow-up to annotation n1');
    // Collected once: the next result doesn't repeat them, and the feed shows them delivered.
    expect((await call('list_pending')).join('\n')).not.toContain(INBOX_HEADING);
    const messages = (await feed()).entries.filter((e: { kind: string; from?: string }) => e.kind === 'message' && e.from === 'developer');
    expect(messages.map((e: { delivered: boolean }) => e.delivered)).toEqual([true, true]);
  });
  it('wakes a waiting watch for a ticket request, and hands it over at the end of the result', async () => {
    const { root, d } = await daemon();
    const { call } = await connectCursor(d, root, 'c1');
    for (let i = 0; i < 50 && !(await raw(d, { path: '/feed' })).body.sessions.some((x: { connected: boolean }) => x.connected); i++) await new Promise((r) => setTimeout(r, 20));
    const started = Date.now();
    const watching = call('watch', { timeout_seconds: 20 });
    await new Promise((r) => setTimeout(r, 200));
    const made = await raw(d, { method: 'POST', path: '/drafts', body: { system: 's', user: 'u', comment: 'button too small', page: 'https://staging.example.com/' } });
    expect(made.body.agent).toBe('Cursor');
    const result = await watching;
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(result.at(-1)).toContain(INBOX_HEADING);
    expect(result.at(-1)).toContain(`ticket for their UI note (request ${made.body.id as string})`);
  });
});

describe('MCP tools', () => {
  async function connect(d: Daemon, root: string, session?: string) {
    const server = createMcpServer(new DaemonClient(root, { port: d.port, token: TOKEN }, () => {}), session);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '0' });
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; isError?: boolean };
      return { text: r.content[0]!.text, isError: !!r.isError };
    };
    return { client, call, server };
  }

  it('declares itself a Claude Code channel and pushes new annotations', async () => {
    const { root, d } = await daemon();
    const { client, server } = await connect(d, root);
    expect(client.getServerCapabilities()?.experimental).toEqual({ 'claude/channel': {}, 'claude/channel/permission': {} });
    expect(client.getInstructions()).toContain('<channel source="agentic-ui"');

    const events: Array<{ content: string; meta: Record<string, string> }> = [];
    client.fallbackNotificationHandler = async (n) => { if (n.method === 'notifications/claude/channel') events.push(n.params as never); };
    const channel = startChannel(server, new DaemonClient(root, { port: d.port, token: TOKEN }, () => {}), { retryMs: 50 });
    try {
      await new Promise((r) => setTimeout(r, 100));
      await send(d, [annotation('a1', root, 'Make this full width')]);
      await send(d, [annotation('a2', root), annotation('a3', root)]);
      for (let i = 0; i < 50 && events.flatMap((e) => e.meta.annotation_ids!.split(',')).length < 3; i++) await new Promise((r) => setTimeout(r, 50));
      expect(events.flatMap((e) => e.meta.annotation_ids!.split(','))).toEqual(['a1', 'a2', 'a3']);
      expect(events[0]!.content).toContain('Comment: Make this full width');
      expect(events[0]!.content).toContain('Call acknowledge');
      expect(events[0]!.meta.page_url).toBe('http://localhost:5173/orders');
      for (const e of events) for (const key of Object.keys(e.meta)) expect(key).toMatch(/^[A-Za-z0-9_]+$/);
    } finally {
      channel.stop();
    }
  });

  it('makes a pairing code the extension can redeem', async () => {
    const { root, d } = await daemon();
    const { call } = await connect(d, root);
    const r = await call('pair_extension');
    const code = /Pairing code: (\d+-\d{6})/.exec(r.text)?.[1];
    expect(code?.startsWith(`${d.port}-`)).toBe(true);
    const ext = `chrome-extension://${'a'.repeat(32)}`;
    const done = await raw(d, { method: 'POST', path: '/pair/complete', token: null, headers: { origin: ext }, body: { code } });
    expect(done.status).toBe(200);
  });

  it('tells a second session that an annotation is taken', async () => {
    const { root, d } = await daemon();
    await send(d, [annotation('a1', root)]);
    const one = await connect(d, root, 'session-one');
    const two = await connect(d, root, 'session-two');
    expect((await one.call('acknowledge', { id: 'a1' })).text).toContain('Marked a1 as acknowledged');
    const r = await two.call('acknowledge', { id: 'a1' });
    expect(r.isError).toBe(false);
    expect(r.text).toContain('Not acknowledged: another Claude Code session is already working on this annotation. Skip a1');
  });

  it('asks the developer on the pin and returns the answer', async () => {
    const { root, d } = await daemon();
    await send(d, [annotation('a1', root)]);
    const { call } = await connect(d, root, 's1');
    const asking = call('ask_developer', { id: 'a1', question: 'Which blue?', options: ['Primary', 'Sky'] });
    let ask: any;
    for (let i = 0; i < 50 && !ask; i++) {
      ask = (await raw(d, { path: '/annotations?ids=a1' })).body.updates[0].ask;
      if (!ask) await new Promise((r) => setTimeout(r, 20));
    }
    expect(ask).toMatchObject({ kind: 'question', text: 'Which blue?', options: ['Primary', 'Sky'] });
    expect(d.store.get('a1')!.status).toBe('acknowledged');
    expect((await raw(d, { method: 'POST', path: '/annotations/a1/answer', body: { askId: 'nope', text: 'x' } })).status).toBe(410);
    expect((await raw(d, { method: 'POST', path: '/annotations/a1/answer', body: { askId: ask.id, text: 'Sky' } })).status).toBe(200);
    expect((await asking).text).toBe('The developer answered: Sky');
    expect((await raw(d, { path: '/annotations?ids=a1' })).body.updates[0].ask).toBeNull();
  });

  it('drafts a ticket for a tester: pushed over the channel, read with get_ticket_request, handed back with submit_ticket_draft', async () => {
    const { root, d } = await daemon();
    const draft = { system: 'You write UI bug tickets.', user: "Tester's note: button too small", schema: { type: 'object', required: ['title'] }, comment: 'button too small', page: 'https://staging.example.com/orders', image: 'data:image/png;base64,iVBORw0KGgo=' };
    // No session yet: the extension hears so at once.
    expect((await raw(d, { method: 'POST', path: '/drafts', body: draft })).status).toBe(409);

    const { client, server } = await connect(d, root, 's1');
    expect(client.getInstructions()).toContain('kind="ticket_request"');
    const events: Array<{ content: string; meta: Record<string, string> }> = [];
    client.fallbackNotificationHandler = async (n) => { if (n.method === 'notifications/claude/channel') events.push(n.params as never); };
    const channel = startChannel(server, new DaemonClient(root, { port: d.port, token: TOKEN }, () => {}), { retryMs: 50, session: 's1' });
    try {
      for (let i = 0; i < 50 && !(await raw(d, { path: '/feed' })).body.sessions.some((x: { connected: boolean }) => x.connected); i++) await new Promise((r) => setTimeout(r, 20));
      const made = await raw(d, { method: 'POST', path: '/drafts', body: draft });
      expect(made.status).toBe(200);
      const id = made.body.id as string;
      const waiting = raw(d, { path: `/drafts/${id}?timeout=10` });

      for (let i = 0; i < 50 && events.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
      expect(events[0]!.meta).toEqual({ kind: 'ticket_request', request_id: id });
      expect(events[0]!.content).toContain('"button too small" on https://staging.example.com/orders');
      expect(events[0]!.content).toContain('do not change any code');

      const req = (await client.callTool({ name: 'get_ticket_request', arguments: { request_id: id } })) as { content: Array<{ type: string; text?: string; mimeType?: string }> };
      expect(req.content[0]!.text).toContain('You write UI bug tickets.');
      expect(req.content[0]!.text).toContain("Tester's note: button too small");
      expect(req.content[0]!.text).toContain('{"type":"object","required":["title"]}');
      expect(req.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });

      const bad = (await client.callTool({ name: 'submit_ticket_draft', arguments: { request_id: id, ticket: '{not json' } })) as { isError?: boolean };
      expect(bad.isError).toBe(true);
      const sent = (await client.callTool({ name: 'submit_ticket_draft', arguments: { request_id: id, ticket: { title: 'Apply button too narrow' } } })) as { content: Array<{ text: string }> };
      expect(sent.content[0]!.text).toContain('Sent.');
      expect((await waiting).body).toMatchObject({ state: 'done', text: '{"title":"Apply button too narrow"}', agent: 'Claude Code' });
      // Answered once.
      const again = (await client.callTool({ name: 'submit_ticket_draft', arguments: { request_id: id, ticket: { title: 'x' } } })) as { content: Array<{ text: string }> };
      expect(again.content[0]!.text).toContain('already drafted');
    } finally {
      channel.stop();
    }
  });

  it('hands a late answer to the asking session over the channel', async () => {
    const { root, d } = await daemon();
    await send(d, [annotation('a1', root)]);
    const created = await raw(d, { method: 'POST', path: '/annotations/a1/ask', body: { session: 's1', question: 'Round or square?' } });
    const askId = created.body.ask.id;
    // Answered between two polls of the tool: kept for its next poll.
    await raw(d, { method: 'POST', path: '/annotations/a1/answer', body: { askId, text: 'Round' } });
    expect((await raw(d, { path: `/asks/${askId}?timeout=1` })).body.answer).toEqual({ askId, text: 'Round' });

    // The tool stopped waiting: the answer goes to the session's inbox, and the channel pushes it.
    const again = (await raw(d, { method: 'POST', path: '/annotations/a1/ask', body: { session: 's1', question: 'Which radius?' } })).body.ask.id;
    expect((await raw(d, { method: 'POST', path: `/asks/${again}/detach` })).body).toEqual({ answer: null, open: true });
    const { client, server } = await connect(d, root, 's1');
    const events: Array<{ content: string; meta: Record<string, string> }> = [];
    client.fallbackNotificationHandler = async (n) => { if (n.method === 'notifications/claude/channel') events.push(n.params as never); };
    const channel = startChannel(server, new DaemonClient(root, { port: d.port, token: TOKEN }, () => {}), { retryMs: 50, session: 's1' });
    try {
      await raw(d, { method: 'POST', path: '/annotations/a1/answer', body: { askId: again, text: '8px' } });
      for (let i = 0; i < 50 && events.length === 0; i++) await new Promise((r) => setTimeout(r, 50));
      expect(events[0]!.meta).toEqual({ kind: 'answer', annotation_id: 'a1' });
      expect(events[0]!.content).toContain('Question: Which radius?');
      expect(events[0]!.content).toContain('Answer: 8px');
    } finally {
      channel.stop();
    }
  });

  it('relays permission prompts to the pin of the note being worked on, and the verdict back', async () => {
    const { root, d } = await daemon();
    await send(d, [annotation('a1', root)]);
    const { client, server, call } = await connect(d, root, 's1');
    const verdicts: unknown[] = [];
    client.fallbackNotificationHandler = async (n) => { if (n.method === 'notifications/claude/channel/permission') verdicts.push(n.params); };
    const request = (id: string) => client.notification({
      method: 'notifications/claude/channel/permission_request',
      params: { request_id: id, tool_name: 'Bash', description: 'Run the tests', input_preview: '{"command":"pnpm test"}' },
    });
    const askOf = async () => (await raw(d, { path: '/annotations?ids=a1' })).body.updates[0].ask;
    const until = async (fn: () => Promise<boolean>) => { for (let i = 0; i < 50 && !(await fn()); i++) await new Promise((r) => setTimeout(r, 20)); };

    // Not working on any note: nothing to show it on.
    await request('abcde');
    await new Promise((r) => setTimeout(r, 100));
    expect(await askOf()).toBeNull();

    await call('acknowledge', { id: 'a1' });
    await request('fghij');
    await until(async () => !!(await askOf()));
    expect(await askOf()).toEqual({ id: 'fghij', kind: 'permission', text: 'Claude wants to use Bash: Run the tests', detail: '{"command":"pnpm test"}' });

    const channel = startChannel(server, new DaemonClient(root, { port: d.port, token: TOKEN }, () => {}), { retryMs: 50, session: 's1' });
    try {
      expect((await raw(d, { method: 'POST', path: '/annotations/a1/answer', body: { askId: 'fghij', behavior: 'maybe' } })).status).toBe(400);
      expect((await raw(d, { method: 'POST', path: '/annotations/a1/answer', body: { askId: 'fghij', behavior: 'allow' } })).status).toBe(200);
      await until(async () => verdicts.length > 0);
      expect(verdicts).toEqual([{ request_id: 'fghij', behavior: 'allow' }]);
      expect(await askOf()).toBeNull();
    } finally {
      channel.stop();
    }

    expect(toolLabel('mcp__plugin_agentic-ui_agentic-ui__resolve')).toBe('resolve (agentic-ui)');
    expect(toolLabel('mcp__github__create_issue')).toBe('create_issue (github)');
    expect(toolLabel('Edit')).toBe('Edit');

    // Answered in the terminal instead: the next call from the session withdraws it from the pin.
    await request('kmnop');
    await until(async () => !!(await askOf()));
    await call('resolve', { id: 'a1', summary: 'Done' });
    expect(await askOf()).toBeNull();
  });

  it('keeps a session feed: presence, notes, every permission prompt, and messages both ways', async () => {
    const { root, d } = await daemon();
    const { client, server, call } = await connect(d, root, 's1');
    const until = async (fn: () => Promise<boolean> | boolean) => { for (let i = 0; i < 50 && !(await fn()); i++) await new Promise((r) => setTimeout(r, 20)); };
    const feed = async () => (await raw(d, { path: '/feed' })).body;

    // The session shows up with its client as soon as the MCP handshake ends.
    await until(async () => (await feed()).sessions.length > 0);
    expect((await feed()).sessions).toEqual([expect.objectContaining({ id: 's1', client: 'test 0', agent: 'Claude Code', connected: true })]);

    const channelEvents: Array<{ content: string; meta: Record<string, string> }> = [];
    const verdicts: unknown[] = [];
    client.fallbackNotificationHandler = async (n) => {
      if (n.method === 'notifications/claude/channel') channelEvents.push(n.params as never);
      if (n.method === 'notifications/claude/channel/permission') verdicts.push(n.params);
    };
    const channel = startChannel(server, new DaemonClient(root, { port: d.port, token: TOKEN }, () => {}), { retryMs: 50, session: 's1' });
    try {
      await send(d, [annotation('a1', root, 'Round the corners')]);
      await call('acknowledge', { id: 'a1', reply: 'On it' });

      // A permission prompt with no note being worked on still reaches the panel, and can be answered there.
      await call('resolve', { id: 'a1', summary: 'Rounded' });
      await client.notification({
        method: 'notifications/claude/channel/permission_request',
        params: { request_id: 'qrstu', tool_name: 'Bash', description: 'List files', input_preview: '{"command":"ls"}' },
      });
      await until(async () => (await feed()).entries.some((e: any) => e.kind === 'permission'));
      expect((await feed()).entries.find((e: any) => e.kind === 'permission')).toMatchObject({ requestId: 'qrstu', tool: 'Bash', text: 'Claude wants to use Bash: List files', detail: '{"command":"ls"}', open: true });
      expect((await raw(d, { method: 'POST', path: '/permissions/qrstu', body: { behavior: 'deny' } })).status).toBe(200);
      expect((await raw(d, { method: 'POST', path: '/permissions/qrstu', body: { behavior: 'allow' } })).status).toBe(410);
      await until(() => verdicts.length > 0);
      expect(verdicts).toEqual([{ request_id: 'qrstu', behavior: 'deny' }]);

      // The developer writes; it arrives as a channel message, and Claude answers with reply.
      expect((await raw(d, { method: 'POST', path: '/messages', body: { text: 'Also check dark mode' } })).status).toBe(200);
      await until(() => channelEvents.some((e) => e.meta.kind === 'message'));
      expect(channelEvents.find((e) => e.meta.kind === 'message')!.content).toContain('Also check dark mode');
      expect((await call('reply', { text: 'Dark mode looks right too' })).text).toContain('Sent');

      const entries = (await feed()).entries.map((e: any) => [e.kind, e.state ?? e.status ?? e.from ?? e.outcome ?? '', e.text ?? e.reply ?? e.notes?.[0]?.comment ?? '']);
      expect(entries).toEqual([
        ['session', 'connected', ''],
        ['notes', '', 'Round the corners'],
        ['status', 'acknowledged', 'On it'],
        ['status', 'resolved', 'Rounded'],
        ['permission', 'deny', 'Claude wants to use Bash: List files'],
        ['message', 'developer', 'Also check dark mode'],
        ['message', 'claude', 'Dark mode looks right too'],
      ]);
    } finally {
      channel.stop();
    }

    // Closing marks the session gone; a message then waits for the next session.
    await raw(d, { method: 'POST', path: '/sessions/s1/close' });
    expect((await feed()).sessions[0].connected).toBe(false);
    expect((await raw(d, { method: 'POST', path: '/messages', body: { text: 'Hello?' } })).body.entry).toMatchObject({ delivered: false });
  });

  it('notices a session that exits, and hands its notes and the developer\'s messages to the next one', async () => {
    const root = tmp();
    const d = await startDaemon({ root, port: 0, token: TOKEN, sessionGoneMs: 200 });
    open.push(d);
    const until = async (fn: () => Promise<boolean> | boolean) => { for (let i = 0; i < 100 && !(await fn()); i++) await new Promise((r) => setTimeout(r, 20)); };
    const feed = async () => (await raw(d, { path: '/feed' })).body;
    const dc = () => new DaemonClient(root, { port: d.port, token: TOKEN }, () => {});

    // Session one picks up a note, then exits without saying goodbye: its channel poll just hangs up.
    const one = await connect(d, root, 's1');
    const chOne = startChannel(one.server, dc(), { retryMs: 50, session: 's1' });
    await until(async () => (await feed()).sessions.some((x: any) => x.id === 's1'));
    await send(d, [annotation('a1', root, 'Round the corners')]);
    await one.call('acknowledge', { id: 'a1' });
    chOne.stop();
    await until(async () => (await feed()).sessions.find((x: any) => x.id === 's1')?.connected === false);
    expect((await feed()).sessions.find((x: any) => x.id === 's1').connected).toBe(false);
    expect(d.store.get('a1')!.status).toBe('pending');

    // A note acknowledged before a daemon restart has no owner left: the next session gets it too.
    d.store.add([annotation('a0', root, 'Old one')]);
    d.store.setStatus('a0', 'acknowledged');

    // With no session, a note and a message wait.
    await send(d, [annotation('a2', root, 'Bigger title')]);
    const sent = await raw(d, { method: 'POST', path: '/messages', body: { text: 'Are you there?' } });
    expect(sent.status).toBe(200);
    expect(sent.body.entry).toMatchObject({ from: 'developer', delivered: false });
    expect(sent.body.entry.session).toBeUndefined();

    // Session two starts: both notes and the message reach it without resending.
    const two = await connect(d, root, 's2');
    const events: Array<{ content: string; meta: Record<string, string> }> = [];
    two.client.fallbackNotificationHandler = async (n) => { if (n.method === 'notifications/claude/channel') events.push(n.params as never); };
    const chTwo = startChannel(two.server, dc(), { retryMs: 50, session: 's2' });
    try {
      await until(() => events.some((e) => e.meta.kind === 'message') && events.some((e) => e.meta.annotation_ids));
      expect(events.filter((e) => e.meta.annotation_ids).flatMap((e) => e.meta.annotation_ids!.split(',')).sort()).toEqual(['a0', 'a1', 'a2']);
      expect(events.find((e) => e.meta.kind === 'message')!.content).toContain('Are you there?');
      await until(async () => (await feed()).entries.some((e: any) => e.kind === 'message' && e.delivered === true));
      expect((await feed()).entries.find((e: any) => e.kind === 'message')).toMatchObject({ session: 's2', delivered: true });
    } finally {
      chTwo.stop();
    }
  });

  it('a message sent after a session died, but before the bridge noticed, goes to the next session', async () => {
    const root = tmp();
    const d = await startDaemon({ root, port: 0, token: TOKEN, sessionGoneMs: 400 });
    open.push(d);
    const until = async (fn: () => Promise<boolean> | boolean) => { for (let i = 0; i < 100 && !(await fn()); i++) await new Promise((r) => setTimeout(r, 20)); };
    const feed = async () => (await raw(d, { path: '/feed' })).body;
    const dc = () => new DaemonClient(root, { port: d.port, token: TOKEN }, () => {});

    const one = await connect(d, root, 's1');
    const chOne = startChannel(one.server, dc(), { retryMs: 50, session: 's1' });
    await until(async () => (await feed()).sessions.some((x: any) => x.id === 's1'));
    await new Promise((r) => setTimeout(r, 100)); // its channel poll is waiting at the bridge
    chOne.stop();
    // Still shown as connected: the message is addressed to the dead session.
    const sent = (await raw(d, { method: 'POST', path: '/messages', body: { text: 'active ?' } })).body.entry;
    expect(sent).toMatchObject({ session: 's1', delivered: false });
    await until(async () => (await feed()).sessions.find((x: any) => x.id === 's1')?.connected === false);

    const two = await connect(d, root, 's2');
    const events: Array<{ content: string; meta: Record<string, string> }> = [];
    two.client.fallbackNotificationHandler = async (n) => { if (n.method === 'notifications/claude/channel') events.push(n.params as never); };
    const chTwo = startChannel(two.server, dc(), { retryMs: 50, session: 's2' });
    try {
      await until(() => events.some((e) => e.meta.kind === 'message'));
      expect(events.find((e) => e.meta.kind === 'message')!.content).toContain('active ?');
      await until(async () => (await feed()).entries.find((e: any) => e.id === sent.id)?.delivered === true);
      expect((await feed()).entries.find((e: any) => e.id === sent.id)).toMatchObject({ session: 's2', delivered: true });
    } finally {
      chTwo.stop();
    }
  });

  it('follow-ups reopen a note, reach the session that fixed it, and build a thread with its replies', async () => {
    const { root, d } = await daemon();
    const until = async (fn: () => Promise<boolean> | boolean) => { for (let i = 0; i < 100 && !(await fn()); i++) await new Promise((r) => setTimeout(r, 20)); };
    await send(d, [annotation('a1', root, 'Round the corners')]);
    const { client, server, call } = await connect(d, root, 's1');
    const events: Array<{ content: string; meta: Record<string, string> }> = [];
    client.fallbackNotificationHandler = async (n) => { if (n.method === 'notifications/claude/channel') events.push(n.params as never); };
    const channel = startChannel(server, new DaemonClient(root, { port: d.port, token: TOKEN }, () => {}), { retryMs: 50, session: 's1' });
    try {
      await call('acknowledge', { id: 'a1' });
      await call('resolve', { id: 'a1', summary: 'Rounded to 8px' });
      expect((await raw(d, { method: 'POST', path: '/annotations/a1/followups', body: { text: '' } })).status).toBe(400);
      expect((await raw(d, { method: 'POST', path: '/annotations/nope/followups', body: { text: 'x' } })).status).toBe(404);

      const r = await raw(d, { method: 'POST', path: '/annotations/a1/followups', body: { text: 'Make it 12px' } });
      expect(r.body.update).toMatchObject({ id: 'a1', status: 'pending' });
      expect(r.body.update.thread.map((m: any) => [m.from, m.text])).toEqual([['agent', 'Rounded to 8px'], ['developer', 'Make it 12px']]);
      await until(() => events.some((e) => e.meta.kind === 'followup'));
      const ev = events.find((e) => e.meta.kind === 'followup')!;
      expect(ev.meta).toEqual({ kind: 'followup', annotation_id: 'a1' });
      expect(ev.content).toContain('Make it 12px');
      expect(ev.content).toContain('Round the corners');
      // Claude sees the conversation in the note itself.
      expect((await call('list_pending')).text).toContain('- Developer: Make it 12px');

      // A second follow-up, then Claude resolves again: everything stays, in order.
      await raw(d, { method: 'POST', path: '/annotations/a1/followups', body: { text: 'And on hover too' } });
      await call('acknowledge', { id: 'a1' });
      await call('resolve', { id: 'a1', summary: '12px, hover included' });
      const sync = (await raw(d, { path: '/annotations?ids=a1' })).body.updates[0];
      expect(sync.status).toBe('resolved');
      expect(sync.thread.map((m: any) => m.text)).toEqual(['Rounded to 8px', 'Make it 12px', 'And on hover too', '12px, hover included']);
      const feedEntries = (await raw(d, { path: '/feed' })).body.entries.filter((e: any) => e.kind === 'message');
      expect(feedEntries.map((e: any) => [e.note, e.text])).toEqual([['a1', 'Make it 12px'], ['a1', 'And on hover too']]);
    } finally {
      channel.stop();
    }
  });

  it('inspect_flow reads a flow\'s replay saved in the project', async () => {
    const { root, d } = await daemon();
    const { call } = await connect(d, root);
    const T0 = Date.parse('2026-11-14T10:00:00.000Z');
    const el = (id: number, tagName: string, attributes: Record<string, string>, childNodes: unknown[] = []) => ({ type: 2, id, tagName, attributes, childNodes });
    const file = {
      flow: { startedAt: new Date(T0).toISOString(), durationMs: 5000, page: { url: 'http://localhost:5173/cart', title: 'Cart' } },
      steps: [{ id: 's1', comment: 'Stuck', flow: { step: 1, t: 3000 }, target: { elements: [{ selector: '.cart' }] } }],
      events: [],
      replay: {
        format: 'rrweb', version: '2.2.0', events: [
          { type: 4, timestamp: T0, data: { href: 'http://localhost:5173/cart', width: 800, height: 600 } },
          { type: 2, timestamp: T0 + 10, data: { node: { type: 0, id: 1, childNodes: [el(2, 'html', {}, [el(3, 'body', {}, [el(4, 'div', { class: 'cart' }, [el(5, 'button', { id: 'pay' }, [{ type: 3, id: 6, textContent: 'Pay' }])])])])] } } },
          { type: 3, timestamp: T0 + 1000, data: { source: 2, type: 2, id: 5 } },
          { type: 3, timestamp: T0 + 1200, data: { source: 0, texts: [], attributes: [{ id: 4, attributes: { class: 'cart busy' } }], removes: [], adds: [] } },
        ],
      },
    };
    const saved = await new Promise<RawResponse>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: d.port, method: 'POST', path: '/flows/rec-1/replay', headers: { host: `127.0.0.1:${d.port}`, 'x-agentic-ui-token': TOKEN, 'content-type': 'application/json' } }, (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: JSON.parse(data) }));
      });
      req.on('error', reject);
      req.end(JSON.stringify(file));
    });
    expect(saved.body.file).toBe('.agentic-ui/flows/flow-rec-1.json');
    expect(BRIDGE_API).toBeGreaterThanOrEqual(7);
    const note = flowNote({ id: 'rec-1', title: 'Pay is stuck', description: '', page: file.flow.page, startedAt: file.flow.startedAt, size: { width: 800, height: 600 }, replay: saved.body.file });
    expect(note.comment).toContain('Replay: .agentic-ui/flows/flow-rec-1.json');
    await send(d, [note]);

    const timeline = await call('inspect_flow', { id: 'flow-rec-1' });
    expect(timeline.text).toContain('Clicked button#pay "Pay"');
    expect(timeline.text).toContain('div.cart "Pay" got class busy');
    expect((await call('inspect_flow', { id: 'rec-1', step: 1, around: 0 })).text).toContain('<div class="cart busy">');
    // A flow without a replay, and a note that isn't a flow.
    await send(d, [flowNote({ id: 'rec-2', title: '', description: '', page: file.flow.page, startedAt: file.flow.startedAt, size: { width: 1, height: 1 } }), annotation('n1', root, 'x')]);
    expect((await call('inspect_flow', { id: 'flow-rec-2' })).text).toContain('recorded as video only');
    expect((await call('inspect_flow', { id: 'n1' })).isError).toBe(true);
  });

  it('lists, reads, and resolves annotations', async () => {
    const { root, d } = await daemon();
    const { client, call } = await connect(d, root);
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(['acknowledge', 'ask_developer', 'dismiss', 'get_annotation', 'get_ticket_request', 'inspect_flow', 'list_pending', 'pair_extension', 'reply', 'resolve', 'submit_ticket_draft', 'watch']);
    expect((await call('list_pending')).text).toContain('No pending annotations');

    await send(d, [annotation('a1', root, 'Make this full width')]);
    const list = (await call('list_pending')).text;
    expect(list).toContain('1 annotation waiting');
    expect(list).toContain('ID: a1');
    expect(list).toContain('Comment: Make this full width');
    expect(list).toContain('Component source: src/ui/Button.tsx:8');
    expect(JSON.parse((await call('get_annotation', { id: 'a1' })).text).id).toBe('a1');

    expect((await call('acknowledge', { id: 'a1', reply: 'On it' })).text).toContain('acknowledged');
    expect((await call('resolve', { id: 'a1', summary: 'Added w-full on mobile' })).isError).toBe(false);
    expect(d.store.get('a1')).toMatchObject({ status: 'resolved', reply: 'Added w-full on mobile' });
    expect((await call('list_pending')).text).toContain('No pending annotations');
  });

  it('reports errors as tool errors', async () => {
    const { root, d } = await daemon();
    const { call } = await connect(d, root);
    const r = await call('get_annotation', { id: 'nope' });
    expect(r).toEqual({ isError: true, text: 'Bridge error: no annotation with id nope' });
    expect((await call('dismiss', { id: 'nope', reason: 'x' })).isError).toBe(true);
  });

  it('watch waits for new annotations', async () => {
    const { root, d } = await daemon();
    const { call } = await connect(d, root);
    const watching = call('watch', { timeout_seconds: 10 });
    await new Promise((r) => setTimeout(r, 100));
    await send(d, [annotation('a1', root)]);
    expect((await watching).text).toContain('1 new annotation');
    expect((await call('watch', { timeout_seconds: 1 })).text).toContain('No new annotations in 1 seconds');
  });
});

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

describe.skipIf(!existsSync(cli))('stdio MCP server (built CLI)', () => {
  it('creates the config, starts the daemon on its own, and serves tools', async () => {
    const root = tmp();
    const transport = new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp', '--root', root], stderr: 'pipe' });
    const client = new Client({ name: 'test', version: '0' });
    try {
      await client.connect(transport);
      const r = (await client.callTool({ name: 'list_pending', arguments: {} })) as { content: Array<{ text: string }> };
      expect(r.content[0]!.text).toContain('No pending annotations');
      const config = JSON.parse(readFileSync(bridgePaths(root).config, 'utf8'));
      const health = await fetch(`http://127.0.0.1:${config.port}/health`, { headers: { 'x-agentic-ui-token': config.token } });
      expect(health.status).toBe(200);
      expect(existsSync(bridgePaths(root).pid)).toBe(true);
    } finally {
      await client.close();
      const pid = Number(readFileSync(bridgePaths(root).pid, 'utf8'));
      process.kill(pid, 'SIGTERM');
    }
  });
});

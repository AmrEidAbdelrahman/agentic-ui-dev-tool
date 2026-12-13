import { afterEach, describe, expect, it, vi } from 'vitest';
import { toMarkdown, type Annotation } from '@agentic-ui/core';
import { mcp } from '../src/index.js';

const config = { port: 47123, token: 'tok' };
const a = (id: string) => ({ id }) as Annotation;

function mockFetch(impl: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const fn = vi.fn(async (url: string, init: RequestInit) => impl(url, init));
  vi.stubGlobal('fetch', fn);
  return fn;
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

afterEach(() => vi.unstubAllGlobals());

describe('mcp handler', () => {
  it('is a two-way handler for schema v1', () => {
    expect(mcp(config)).toMatchObject({ name: 'mcp', label: 'Send to Claude Code', twoWay: true, schemaVersions: [1] });
  });

  it('sends the batch with the token and reports duplicates', async () => {
    const fetch = mockFetch(() => json({ ok: true, accepted: 1 }));
    const res = await mcp(config).send([a('1'), a('2')], { toMarkdown });
    expect(res).toEqual({ ok: true, message: "Sent 2 notes to Claude Code (1 already there). If Claude doesn't start on them, ask it to fix the pending annotations." });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('http://127.0.0.1:47123/annotations');
    expect((init.headers as Record<string, string>)['x-agentic-ui-token']).toBe('tok');
    expect(JSON.parse(init.body as string)).toEqual({ annotations: [{ id: '1' }, { id: '2' }] });
  });

  it('explains how to start the bridge when it is not running', async () => {
    mockFetch(() => { throw new TypeError('fetch failed'); });
    const handler = mcp(config);
    expect(await handler.available!()).toBe(false);
    expect((await handler.send([a('1')], { toMarkdown })).message).toContain('Start Claude Code in this project with the agentic-ui plugin');
  });

  it('passes bridge errors through', async () => {
    mockFetch(() => json({ ok: false, error: 'expected { annotations: Annotation[] }' }, 400));
    expect((await mcp(config).send([a('1')], { toMarkdown })).message).toBe('Bridge error: expected { annotations: Annotation[] }');
  });

  it('syncs in chunks of 50 ids', async () => {
    const fetch = mockFetch((url) => {
      const ids = new URL(url).searchParams.get('ids')!.split(',');
      return json({ updates: ids.map((id) => ({ id, status: 'resolved' })) });
    });
    const ids = Array.from({ length: 120 }, (_, i) => `id${i}`);
    expect(await mcp(config).sync!(ids)).toHaveLength(120);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('resolves server frames, or returns nulls when the bridge is unreachable', async () => {
    mockFetch(() => json({ locations: [{ file: 'app/page.tsx', line: 3 }] }));
    const frame = { url: 'about://React/Server/file:///p/x.js?1', line: 1, column: 1 };
    expect(await mcp(config).resolveServerFrames([frame])).toEqual([{ file: 'app/page.tsx', line: 3 }]);
    mockFetch(() => { throw new TypeError('fetch failed'); });
    expect(await mcp(config).resolveServerFrames([frame, frame])).toEqual([null, null]);
  });
});

describe('mcpFromEnv', () => {
  it('parses <port>:<token> and ignores missing or malformed values', async () => {
    const { mcpFromEnv } = await import('../src/index.js');
    expect(mcpFromEnv('47123:0123456789abcdef0123')?.name).toBe('mcp');
    expect(mcpFromEnv(undefined)).toBeNull();
    expect(mcpFromEnv('')).toBeNull();
    expect(mcpFromEnv('47123')).toBeNull();
    expect(mcpFromEnv('abc:0123456789abcdef0123')).toBeNull();
    expect(mcpFromEnv('47123:short')).toBeNull();
  });
});

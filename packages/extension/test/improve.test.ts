import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Annotation } from '@agentic-ui/core';
import { forgetChromeCheck, improveNote, improveSettings } from '../src/improve/worker.js';
import { describeModel, IMPROVE_KEY, IMPROVE_SECRET_KEY, normalizeImprove } from '../src/improve/settings.js';

const ORIGIN = 'https://shop.test';
const note: Annotation = {
  schemaVersion: 1, id: 'n', createdAt: '2026-11-17T00:00:00Z', comment: 'save doesn\'t work', status: 'draft',
  page: { url: `${ORIGIN}/orders/new`, title: 'New order', viewport: { width: 1280, height: 800, dpr: 1 }, colorScheme: 'light' },
  target: { kind: 'element', elements: [{ selector: 'button', tag: 'button', rect: { x: 0, y: 0, width: 80, height: 30 }, anchors: { text: 'Save' } }] },
  details: { requests: [{ url: '/orders', status: 500, kind: 'fetch', secondsAgo: 1 }] },
  screenshot: { dataUrl: 'data:image/png;base64,QUJD', rect: { x: 0, y: 0, width: 80, height: 30 } },
};
const answer = { question: '', options: [], title: 'Saving an order fails with a server error', summary: '', expected: 'The order is saved', actual: 'POST /orders answers 500', steps: [], severity: 'High', severityReason: 'Main task broken', type: 'Functional' };

function fakeChrome(sync: Record<string, unknown>, local: Record<string, unknown>, granted = true) {
  const get = (store: Record<string, unknown>) => async (k: string | null) => (k === null ? store : { [k]: store[k] });
  (globalThis as { chrome?: unknown }).chrome = {
    storage: { sync: { get: get(sync) }, local: { get: get(local) } },
    permissions: { contains: async () => granted },
  };
}

describe('Improve in the service worker', () => {
  const offscreen = { status: async () => 'unsupported', run: async () => { throw new Error('no'); } };
  beforeEach(() => { vi.restoreAllMocks(); forgetChromeCheck(); });
  afterEach(() => { delete (globalThis as { chrome?: unknown }).chrome; vi.unstubAllGlobals(); });

  it('automatic: uses the saved key, sends the note and screenshot to Anthropic and reads the draft', async () => {
    fakeChrome({ [IMPROVE_KEY]: { provider: 'auto', keyProvider: 'anthropic' } }, { [IMPROVE_SECRET_KEY]: { apiKey: 'sk-test' } });
    const fetch = vi.fn(async () => new Response(JSON.stringify({ content: [{ type: 'text', text: JSON.stringify(answer) }], stop_reason: 'end_turn' })));
    vi.stubGlobal('fetch', fetch);
    const d = await improveNote(ORIGIN, note, { flowSteps: [] }, offscreen);
    expect(d.report).toMatchObject({ title: 'Saving an order fails with a server error', severity: 'High', by: 'Anthropic claude-opus-5-5', trackers: { jira: 'High' } });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init.headers).toMatchObject({ 'x-api-key': 'sk-test', 'anthropic-dangerous-direct-browser-access': 'true' });
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('claude-opus-5-5');
    expect(body.output_config.format.type).toBe('json_schema');
    expect(body.messages[0].content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } });
    expect(body.messages[0].content[1].text).toContain('/orders');
  });

  it('never sends a screenshot from a site with screenshots off', async () => {
    fakeChrome({ [IMPROVE_KEY]: { provider: 'openai', keyProvider: 'openai' }, [`site:${ORIGIN}`]: { screenshots: false } }, { [IMPROVE_SECRET_KEY]: { apiKey: 'k' } });
    const fetch = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] })));
    vi.stubGlobal('fetch', fetch);
    await improveNote(ORIGIN, note, {}, offscreen);
    const body = JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(JSON.stringify(body)).not.toContain('image_url');
    const s = await improveSettings(ORIGIN, offscreen.status);
    expect(s?.model?.privacy).toBe('Sends the note to OpenAI.');
  });

  it('without a key or Chrome\'s model there is no model, only the form; turning the form off too hides ticket fields', async () => {
    fakeChrome({ [IMPROVE_KEY]: { provider: 'auto' } }, {});
    expect(await improveSettings(ORIGIN, offscreen.status)).toMatchObject({ model: null });
    await expect(improveNote(ORIGIN, note, {}, offscreen)).rejects.toThrow(/No model/);
    fakeChrome({ [IMPROVE_KEY]: { provider: 'none', form: false } }, {});
    expect(await improveSettings(ORIGIN, offscreen.status)).toBeNull();
  });

  it('automatic falls back to Chrome\'s model when it is ready, and says nothing leaves the computer', async () => {
    fakeChrome({ [IMPROVE_KEY]: {} }, {});
    const s = await improveSettings(ORIGIN, async () => 'available');
    expect(s?.model).toEqual({ label: 'Chrome\'s built-in AI', privacy: 'On-device: nothing leaves your computer.' });
  });

  it('turns an API error into a message for the toolbar', async () => {
    fakeChrome({ [IMPROVE_KEY]: { provider: 'gemini', keyProvider: 'gemini' } }, { [IMPROVE_SECRET_KEY]: { apiKey: 'bad' } });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":{"message":"API key not valid"}}', { status: 403 })));
    await expect(improveNote(ORIGIN, note, {}, offscreen)).rejects.toThrow(/API key was refused/);
  });

  it('describes each tier', () => {
    expect(describeModel('ollama', '', true).privacy).toBe('Sends the note and screenshot to Ollama on this computer.');
    expect(normalizeImprove({ provider: 'bogus', model: '  ', rules: null })).toMatchObject({ provider: 'auto', form: true });
  });
});

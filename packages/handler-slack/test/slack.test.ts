import { describe, expect, it } from 'vitest';
import { toMarkdown, validateConfig, type Annotation, type AnnotationResult } from '@agentic-ui/core';
import { BOT, escapeMrkdwn, noteBlocks, slack, SLACK_CONFIG_SCHEMA, WEBHOOK, type SlackFlow, type SlackLink } from '../src/index.js';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function note(id: string, extra: Partial<Annotation> = {}): Annotation {
  return {
    schemaVersion: 1, id, createdAt: '2026-11-12T10:00:00.000Z', comment: 'Make this <button> full width & tell <!channel>', status: 'draft',
    page: { url: 'https://staging.example.com/orders?a=1&b=2', title: 'Orders', viewport: { width: 390, height: 844, dpr: 3 }, colorScheme: 'light' },
    target: {
      kind: 'element',
      elements: [{ selector: 'button[data-testid="filter-apply"]', tag: 'button', rect: { x: 0, y: 0, width: 100, height: 30 }, anchors: { text: 'Apply filters', testId: 'filter-apply' } }],
    },
    build: { env: 'staging' },
    screenshot: { dataUrl: PNG, rect: { x: 1, y: 2, width: 3, height: 4 } },
    ...extra,
  };
}

const BOT_CONFIG = { connectWith: BOT, token: 'xoxb-1', channel: 'C1' };
const HOOK = 'https://hooks.slack.com/services/T/B/x';
const ctx = (config: Record<string, unknown> = BOT_CONFIG) => ({ toMarkdown, config });

interface Call { url: string; method: string; args: Record<string, string>; headers: Record<string, string>; body: unknown; credentials?: RequestCredentials }
type Reply = { status?: number; body?: unknown; raw?: string; headers?: Record<string, string> };

/** A fake Slack: Web API methods answer from `routes` (by method name), uploads and webhooks succeed. */
function fakeSlack(routes: Record<string, (c: Call, n: number) => Reply | undefined> = {}) {
  const calls: Call[] = [];
  const counts = new Map<string, number>();
  let file = 0;
  let ts = 100;
  const fakeFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const args = typeof init.body === 'string' && url.startsWith('https://slack.com/api/') ? Object.fromEntries(new URLSearchParams(init.body)) : {};
    const c: Call = { url, method: init.method ?? 'GET', args, headers: (init.headers ?? {}) as Record<string, string>, body: init.body, credentials: init.credentials };
    calls.push(c);
    const name = url.startsWith('https://slack.com/api/') ? url.slice('https://slack.com/api/'.length) : url;
    const n = (counts.get(name) ?? 0) + 1;
    counts.set(name, n);
    let res = routes[name]?.(c, n);
    if (!res) {
      if (name === 'files.getUploadURLExternal') res = { body: { ok: true, upload_url: `https://files.slack.com/upload/v1/F${++file}`, file_id: `F${file}` } };
      else if (url.startsWith('https://files.slack.com/upload/')) res = { raw: 'OK - 3' };
      else if (name === 'chat.postMessage') res = { body: { ok: true, channel: args.channel, ts: `${++ts}.0001` } };
      else if (name === 'chat.getPermalink') res = { body: { ok: true, permalink: `https://acme.slack.com/archives/${args.channel}/p${args.message_ts!.replace('.', '')}` } };
      else if (url === HOOK) res = { raw: 'ok' };
      else res = { body: { ok: true } };
    }
    return new Response(res.raw ?? JSON.stringify(res.body), { status: res.status ?? 200, headers: res.headers ?? {} });
  }) as typeof fetch;
  return { calls, fetch: fakeFetch, named: (m: string) => calls.filter((c) => c.url === `https://slack.com/api/${m}`) };
}

describe('settings', () => {
  it('requires the bot fields or the webhook URL, depending on how it connects', () => {
    const bot = validateConfig(SLACK_CONFIG_SCHEMA, {});
    expect(!bot.ok && Object.keys(bot.errors).sort()).toEqual(['channel', 'token']);
    const hook = validateConfig(SLACK_CONFIG_SCHEMA, { connectWith: WEBHOOK });
    expect(!hook.ok && Object.keys(hook.errors)).toEqual(['webhookUrl']);
    expect(validateConfig(SLACK_CONFIG_SCHEMA, { connectWith: WEBHOOK, webhookUrl: HOOK }).ok).toBe(true);
  });

  it('lists only channels the app is in, across pages', async () => {
    const s = fakeSlack({
      'conversations.list': (c) => (c.args.cursor
        ? { body: { ok: true, channels: [{ id: 'C3', name: 'design', is_member: true, is_private: true }] } }
        : { body: { ok: true, channels: [{ id: 'C1', name: 'ui-bugs', is_member: true }, { id: 'C2', name: 'random', is_member: false }], response_metadata: { next_cursor: 'x' } } }),
    });
    const opts = await slack({ fetch: s.fetch }).configOptions!('channel', BOT_CONFIG);
    expect(opts).toEqual([{ value: 'C3', label: '#design (private)' }, { value: 'C1', label: '#ui-bugs' }]);
  });

  it('checks a bot token with auth.test and a webhook with an empty post', async () => {
    const s = fakeSlack({ 'auth.test': () => ({ body: { ok: true, user: 'agentic', team: 'Acme' } }), [HOOK]: () => ({ status: 400, raw: 'no_text' }) });
    const h = slack({ fetch: s.fetch });
    expect(await h.checkConfig!(BOT_CONFIG)).toEqual({ ok: true, message: 'Connected as agentic in Acme.' });
    expect((await h.checkConfig!({ token: 'xoxp-user' })).ok).toBe(false);
    expect((await h.checkConfig!({ connectWith: WEBHOOK, webhookUrl: HOOK })).ok).toBe(true);
    const gone = fakeSlack({ [HOOK]: () => ({ status: 404, raw: 'no_service' }) });
    const r = await slack({ fetch: gone.fetch }).checkConfig!({ connectWith: WEBHOOK, webhookUrl: HOOK });
    expect(r.ok).toBe(false);
    expect(r.message).toContain('rejected the webhook URL');
  });
});

describe('message content', () => {
  it('escapes page text so it can never ping anyone', () => {
    expect(escapeMrkdwn('<!channel> & <@U1>')).toBe('&lt;!channel&gt; &amp; &lt;@U1&gt;');
    // The header is plain text, which never pings; every mrkdwn text is escaped.
    const text = JSON.stringify(noteBlocks(note('a')).filter((b) => b.type !== 'header'));
    expect(text).not.toContain('<!channel>');
    expect(text).toContain('&lt;button&gt; full width &amp; tell &lt;!channel&gt;');
    expect(text).toContain('*Page:* https://staging.example.com/orders?a=1&amp;b=2');
    expect(text).toContain('Agentic UI note `a`');
  });
});

describe('sending with a bot token', () => {
  it('posts one message per note with the screenshot inline and annotation.json in the thread', async () => {
    const s = fakeSlack();
    const saved: AnnotationResult[] = [];
    const r = await slack({ fetch: s.fetch, retryDelayMs: 0 }).send([note('a'), note('b')], { ...ctx(), onResult: (x) => { saved.push(structuredClone(x)); } });
    expect(r.ok).toBe(true);
    expect(r.message).toBe('Posted 2 notes to Slack.');
    const posts = s.named('chat.postMessage');
    expect(posts).toHaveLength(2);
    expect(posts[0]!.headers.authorization).toBe('Bearer xoxb-1');
    expect(posts[0]!.credentials).toBe('omit');
    expect(posts[0]!.args.channel).toBe('C1');
    expect(posts[0]!.args.text).not.toContain('<!channel>');
    const blocks = JSON.parse(posts[0]!.args.blocks!) as Array<{ type: string; slack_file?: { id: string } }>;
    expect(blocks.find((b) => b.type === 'image')?.slack_file).toEqual({ id: 'F1' });
    // The screenshot is completed privately (no channel), annotation.json in the thread.
    const completes = s.named('files.completeUploadExternal');
    expect(completes[0]!.args.channel_id).toBeUndefined();
    expect(completes[1]!.args).toMatchObject({ channel_id: 'C1', thread_ts: '101.0001' });
    expect(JSON.parse(completes[1]!.args.files!)).toEqual([{ id: 'F2', title: 'annotation.json' }]);
    expect(saved[0]!.extensions!.slack).toMatchObject({ attachments: 'pending', ts: '101.0001' });
    expect(r.results![0]).toMatchObject({
      ok: true, link: 'https://acme.slack.com/archives/C1/p1010001',
      extensions: { slack: { channel: 'C1', ts: '101.0001', files: ['F1', 'F2'], inline: true, attachments: 'done' } },
    });
  });

  it('posts without the image, and puts the screenshot in the thread, when Slack never takes the image block', async () => {
    const s = fakeSlack({ 'chat.postMessage': (c) => (c.args.blocks!.includes('slack_file') ? { body: { ok: false, error: 'invalid_blocks' } } : undefined) });
    const r = await slack({ fetch: s.fetch, retryDelayMs: 0 }).send([note('a')], ctx());
    expect(r.ok).toBe(true);
    expect(s.named('chat.postMessage')).toHaveLength(4);
    const link = r.results![0]!.extensions!.slack as Extract<SlackLink, { ts: string }>;
    expect(link.inline).toBe(false);
    const thread = s.named('files.completeUploadExternal').at(-1)!;
    expect(JSON.parse(thread.args.files!).map((f: { title: string }) => f.title)).toEqual(['screenshot.png', 'annotation.json']);
  });

  it('shows a WebP screenshot as PNG, or puts it in the thread when it can\'t be converted', async () => {
    const webp = note('a', { screenshot: { dataUrl: PNG.replace('image/png', 'image/webp'), rect: { x: 0, y: 0, width: 1, height: 1 } } });
    const s = fakeSlack();
    const r = await slack({ fetch: s.fetch, toPng: async () => new Blob([new Uint8Array(3)], { type: 'image/png' }) }).send([webp], ctx());
    expect(s.named('files.getUploadURLExternal')[0]!.args.filename).toBe('screenshot.png');
    expect(r.results![0]!.extensions!.slack).toMatchObject({ inline: true });

    const t = fakeSlack();
    const r2 = await slack({ fetch: t.fetch, toPng: () => Promise.reject(new Error('no canvas')) }).send([webp], ctx());
    // No image block attempted: one post, the WebP in the thread.
    expect(t.named('chat.postMessage')).toHaveLength(1);
    expect(r2.results![0]!.extensions!.slack).toMatchObject({ inline: false });
    expect(t.named('files.getUploadURLExternal').map((c) => c.args.filename)).toEqual(['screenshot.webp', 'annotation.json']);
  });

  it('never posts a second message for a note that already has one', async () => {
    const s = fakeSlack();
    const link: SlackLink = { channel: 'C1', ts: '9.1', url: 'https://acme.slack.com/archives/C1/p91', files: [], inline: true, attachments: 'done' };
    const r = await slack({ fetch: s.fetch }).send([note('a', { extensions: { slack: link } }), note('b', { extensions: { slack: { webhook: true, at: 'x' } } })], ctx());
    expect(r.ok).toBe(true);
    expect(s.named('chat.postMessage')).toHaveLength(0);
  });

  it('points at the channel setting when the app is not in the channel, and keeps notes already posted', async () => {
    const s = fakeSlack({ 'chat.postMessage': (_c, n) => (n > 1 ? { body: { ok: false, error: 'not_in_channel' } } : undefined) });
    const r = await slack({ fetch: s.fetch, retryDelayMs: 0 }).send([note('a'), note('b')], ctx());
    expect(r.ok).toBe(false);
    expect(r.fix).toBe('settings');
    expect(r.fields).toEqual(['channel']);
    expect(r.message).toMatch(/^Posted 1 of 2 notes, then: .*\/invite/);
    expect(r.results!.map((x) => [x.id, x.ok])).toEqual([['a', true], ['b', false]]);
    // The second note's screenshot had no message to go in, so it's deleted again.
    expect(s.named('files.delete').map((c) => c.args.file)).toEqual(['F3']);
  });

  it('waits out a rate limit', async () => {
    const s = fakeSlack({ 'chat.postMessage': (_c, n) => (n === 1 ? { status: 429, headers: { 'retry-after': '0' }, body: { ok: false, error: 'ratelimited' } } : undefined) });
    const r = await slack({ fetch: s.fetch, retryDelayMs: 0, maxRetryAfterMs: 0 }).send([note('a', { screenshot: undefined })], ctx());
    expect(r.ok).toBe(true);
    expect(s.named('chat.postMessage')).toHaveLength(2);
  });

  it('deletes the message and its files, counting one already gone as deleted', async () => {
    const s = fakeSlack({ 'chat.delete': (c) => (c.args.ts === '2.2' ? { body: { ok: false, error: 'message_not_found' } } : undefined) });
    const l = (ts: string, files: string[]): SlackLink => ({ channel: 'C1', ts, url: `u${ts}`, files, inline: true, attachments: 'done' });
    const r = await slack({ fetch: s.fetch }).unfile!([note('a', { extensions: { slack: l('1.1', ['F1', 'F2']) } }), note('b', { extensions: { slack: l('2.2', []) } })], ctx());
    expect(r.ok).toBe(true);
    expect(r.message).toBe('Deleted 2 Slack messages.');
    expect(s.named('files.delete').map((c) => c.args.file)).toEqual(['F1', 'F2']);
  });
});

describe('sending with a webhook', () => {
  it('posts text only and marks the note so it is never posted twice', async () => {
    const s = fakeSlack();
    const r = await slack({ fetch: s.fetch }).send([note('a')], ctx({ connectWith: WEBHOOK, webhookUrl: HOOK }));
    expect(r.ok).toBe(true);
    const post = s.calls.find((c) => c.url === HOOK)!;
    expect(post.credentials).toBe('omit');
    const body = JSON.parse(String(post.body)) as { text: string; blocks: Array<{ type: string }> };
    expect(body.blocks.some((b) => b.type === 'image')).toBe(false);
    expect(s.calls.some((c) => c.url.includes('files.'))).toBe(false);
    expect(r.results![0]!.link).toBeUndefined();
    expect(r.results![0]!.extensions!.slack).toMatchObject({ webhook: true });
  });

  it('points at the webhook URL when Slack removed it', async () => {
    const s = fakeSlack({ [HOOK]: () => ({ status: 403, raw: 'invalid_token' }) });
    const r = await slack({ fetch: s.fetch }).send([note('a')], ctx({ connectWith: WEBHOOK, webhookUrl: HOOK }));
    expect(r).toMatchObject({ ok: false, fix: 'settings', fields: ['webhookUrl'] });
  });
});

describe('recorded flows', () => {
  const flow = (extra: Partial<SlackFlow> = {}): SlackFlow => ({
    title: 'Checkout breaks', description: 'Pay does nothing', video: new Blob([new Uint8Array(10)], { type: 'video/mp4' }), fileName: 'flow-1.mp4',
    page: { url: 'https://staging.example.com/cart', title: 'Cart' }, startedAt: '2026-11-12T10:00:00.000Z', durationMs: 5000,
    size: { width: 1280, height: 720 }, steps: [note('s1', { flow: { id: 'f', step: 1, t: 1000 } })], events: [], ...extra,
  });

  it('posts the flow with the video, step screenshots and flow.json in the thread', async () => {
    const s = fakeSlack();
    const r = await slack({ fetch: s.fetch, retryDelayMs: 0 }).fileFlow(flow(), BOT_CONFIG);
    expect(r).toMatchObject({ key: 'Slack', attached: true, url: 'https://acme.slack.com/archives/C1/p1010001' });
    const titles = s.named('files.completeUploadExternal').flatMap((c) => JSON.parse(c.args.files!).map((f: { title: string }) => f.title));
    expect(titles).toEqual(['flow-1.mp4', 'step-1.png', 'flow.json']);
    expect(s.named('chat.postMessage')[0]!.args.blocks).toContain('in the thread as flow-1.mp4');
  });

  it('links the issue that has the video when a tracker took it first', async () => {
    const s = fakeSlack();
    const r = await slack({ fetch: s.fetch }).fileFlow(flow({ video: null, filedAs: { key: 'SHOP-1', url: 'https://acme.atlassian.net/browse/SHOP-1' } }), BOT_CONFIG);
    expect(r.attached).toBe(false);
    expect(r.message).toContain('linking SHOP-1');
    expect(s.named('chat.postMessage')[0]!.args.blocks).toContain('<https://acme.atlassian.net/browse/SHOP-1|SHOP-1>');
  });

  it('needs a bot token', async () => {
    await expect(slack().fileFlow(flow(), { connectWith: WEBHOOK, webhookUrl: HOOK })).rejects.toThrow(/bot token/);
  });
});

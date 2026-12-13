// Slack: each note becomes one channel message. Two ways to connect:
//   Bot token         chat.postMessage with the screenshot in the message, annotation.json in
//                     its thread; messages can be deleted with their notes, and flows posted
//                     with their video.
//   Incoming webhook  one URL, text only: no screenshots, no deleting, no flows.

import {
  agentJson, decodeDataUrl, noteLead, flowFiles, flowSections, flowTitle, issueDetails, issueTitle, megabytes, truncate, validateConfig,
  type Annotation, type AnnotationResult, type ConfigCheck, type ConfigOption, type ConfigSchema, type FlowFiled, type FlowIssue,
  type Handler, type HandlerContext, type HandlerResult,
} from '@agentic-ui/core';

export const BOT = 'Bot token';
export const WEBHOOK = 'Incoming webhook';

export interface SlackConfig {
  connectWith: typeof BOT | typeof WEBHOOK;
  token?: string;               // xoxb-… bot token
  channel?: string;             // channel ID, e.g. C0123ABCD
  webhookUrl?: string;          // https://hooks.slack.com/services/…
}

const forBot = { field: 'connectWith', equals: BOT } as const;

export const SLACK_CONFIG_SCHEMA: ConfigSchema = {
  type: 'object',
  properties: {
    connectWith: {
      type: 'string', title: 'Connect with', enum: [BOT, WEBHOOK], default: BOT,
      description: 'A bot token posts screenshots, can delete messages with their notes, and posts recorded flows. An incoming webhook is one URL to paste, but posts text only.',
    },
    webhookUrl: {
      type: 'string', title: 'Webhook URL', writeOnly: true, format: 'uri', 'x-show-if': { field: 'connectWith', equals: WEBHOOK },
      description: 'Starts with https://hooks.slack.com/services/. In your Slack app: Incoming Webhooks → Add New Webhook to Workspace, then pick the channel.',
    },
    token: {
      type: 'string', title: 'Bot token', writeOnly: true, 'x-show-if': forBot,
      description: 'Starts with xoxb-. Create a Slack app with the scopes chat:write, files:write, channels:read and groups:read, install it, and copy the Bot User OAuth Token.',
    },
    channel: {
      type: 'string', title: 'Channel', 'x-options': true, 'x-depends': ['token'], 'x-show-if': forBot,
      description: 'Only channels the app was added to are listed. To add it, type /invite @YourApp in the channel.',
    },
  },
  required: ['connectWith', 'token', 'channel', 'webhookUrl'],
};

/** Stored on each annotation under `extensions.slack`. */
export type SlackLink =
  | {
    channel: string;
    ts: string;
    url: string;
    /** Files the app uploaded for the note (deleted with the message). */
    files: string[];
    /** Whether the screenshot is in the message itself; if not, it goes in the thread. */
    inline: boolean;
    /** The thread's files: annotation.json, and the screenshot when it isn't inline. */
    attachments: 'pending' | 'done' | 'failed';
  }
  /** Posted through a webhook: there is no message to link to or delete. */
  | { webhook: true; at: string };

export const LINK_KEY = 'slack';

export class SlackError extends Error {
  constructor(
    /** Slack's error code, e.g. not_in_channel, or an HTTP status for webhooks. */
    readonly code: string, message: string,
    /** Settings fields the error is about. */
    readonly fields: string[] = [],
  ) { super(message); }
}

export interface SlackHandlerOptions {
  /** Settings for the npm package. The extension passes them per send in `ctx.config` instead. */
  config?: Partial<SlackConfig>;
  label?: string;
  /** Replaceable in tests. */
  fetch?: typeof fetch;
  /** Delay between retries, in ms. */
  retryDelayMs?: number;
  /** The longest wait for a rate limit, in ms. */
  maxRetryAfterMs?: number;
  /**
   * Turns a screenshot Slack can't show in a message (WebP) into PNG. Default: OffscreenCanvas,
   * where there is one (the extension's service worker); without it, the screenshot goes in the thread.
   */
  toPng?: (image: Blob) => Promise<Blob>;
}

/** Image types an image block shows. */
const BLOCK_IMAGE = /^image\/(png|jpeg|gif)$/;

async function canvasPng(image: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(image);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return canvas.convertToBlob({ type: 'image/png' });
}

/** A recorded flow for Slack: the video can be gone already, after a tracker took it. */
export type SlackFlow = Omit<FlowIssue, 'video'> & {
  video: Blob | null;
  /** The issue the flow was filed as, linked from the message (and where the video is when it's gone here). */
  filedAs?: { key: string; url: string };
};

const API = 'https://slack.com/api';
/** Slack's limits: a section's text, a header's text, the blocks in a message. */
const SECTION_MAX = 3000;
const HEADER_MAX = 150;
const BLOCKS_MAX = 50;

/** Text for mrkdwn: page text like `<!channel>` must never ping anyone. */
export function escapeMrkdwn(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

type Block = Record<string, unknown>;

const header = (text: string): Block => ({ type: 'header', text: { type: 'plain_text', text: truncate(text.replace(/\s+/g, ' ').trim() || 'Note', HEADER_MAX), emoji: false } });
const context = (text: string): Block => ({ type: 'context', elements: [{ type: 'mrkdwn', text: truncate(text, SECTION_MAX) }] });

/** Sections of at most 3000 characters, split between lines. */
function sections(text: string): Block[] {
  const out: Block[] = [];
  let cur = '';
  for (const line of text.split('\n')) {
    const l = truncate(line, SECTION_MAX);
    if (cur && cur.length + 1 + l.length > SECTION_MAX) { out.push({ type: 'section', text: { type: 'mrkdwn', text: cur } }); cur = ''; }
    cur = cur ? `${cur}\n${l}` : l;
  }
  if (cur.trim()) out.push({ type: 'section', text: { type: 'mrkdwn', text: cur } });
  return out;
}

/** Core's detail lines in mrkdwn: "Page: …" with the label in bold, "- x" as bullets. */
export function detailsMrkdwn(md: string): string {
  return md.split('\n').map((line) => {
    const bullet = /^- (.*)$/.exec(line);
    if (bullet) return `• ${escapeMrkdwn(bullet[1]!)}`;
    const kv = /^([A-Z][\w ]{0,24}): (.*)$/.exec(line);
    if (kv) return `*${kv[1]}:* ${escapeMrkdwn(kv[2]!)}`;
    if (/^\d+\) /.test(line)) return `*${escapeMrkdwn(line)}*`;
    return escapeMrkdwn(line);
  }).join('\n');
}

/** A note's message: its title, comment, screenshot, details, and its ID. */
export function noteBlocks(a: Annotation, image?: { fileId: string }, footer?: string): Block[] {
  const blocks: Block[] = [header(issueTitle(a).replace(/^\[UI\] /, ''))];
  blocks.push(...sections(escapeMrkdwn(noteLead(a))));
  if (image) blocks.push({ type: 'image', slack_file: { id: image.fileId }, alt_text: truncate(`Screenshot: ${a.comment}`, 2000) });
  blocks.push(...sections(detailsMrkdwn(issueDetails(a))));
  blocks.push(context([`Agentic UI note \`${escapeMrkdwn(a.id)}\``, footer].filter(Boolean).join(' · ')));
  return capBlocks(blocks);
}

/** A flow's message: the user's text, steps, problems, and what was recorded. */
export function flowBlocks(f: SlackFlow, video: 'thread' | 'too-large' | 'none'): Block[] {
  // A replay made from the kept minutes has no video at all: no Video line then.
  const { text, steps, problems, facts } = flowSections({ ...f, video: f.video ?? (f.filedAs || !f.replay ? new Blob() : undefined) } as FlowIssue);
  const blocks: Block[] = [header(`Recorded flow: ${flowTitle({ ...f, video: new Blob() } as FlowIssue)}`)];
  if (text) blocks.push(...sections(escapeMrkdwn(text)));
  if (steps.length) blocks.push(...sections(`*Steps*\n${steps.map((s, i) => `${i + 1}. ${escapeMrkdwn(s)}`).join('\n')}`));
  if (problems) blocks.push(...sections(`*${escapeMrkdwn(problems.heading)}*\n${problems.lines.map((l) => `• ${escapeMrkdwn(l)}`).join('\n')}${problems.more ? `\n${escapeMrkdwn(problems.more)}` : ''}`));
  const videoLine = video === 'thread' ? `Video: ${f.size.width}×${f.size.height}, in the thread as ${f.fileName}`
    : f.filedAs ? `Video: attached to ${f.filedAs.key}` : video === 'too-large' ? 'Video: too large to post here' : 'Video: not posted';
  const lines = facts.map((l) => (l.startsWith('Video: ') ? videoLine : l));
  if (f.filedAs) lines.push(`Filed as: <${f.filedAs.url}|${escapeMrkdwn(f.filedAs.key)}>`);
  blocks.push(...sections(lines.map((l) => (l.startsWith('Filed as: ') ? l : detailsMrkdwn(l))).join('\n')));
  return capBlocks(blocks);
}

function capBlocks(blocks: Block[]): Block[] {
  if (blocks.length <= BLOCKS_MAX) return blocks;
  return [...blocks.slice(0, BLOCKS_MAX - 1), context('The rest is in annotation.json in the thread.')];
}

/** Slack's error codes in words, and the settings field each is about. */
function explain(code: string, needed?: string): { message: string; fields: string[] } {
  switch (code) {
    case 'invalid_auth': case 'not_authed': case 'token_revoked': case 'token_expired': case 'account_inactive': case 'not_allowed_token_type':
      return { message: `Slack rejected the bot token (${code}). Copy the Bot User OAuth Token (xoxb-…) from your Slack app's OAuth & Permissions page and update it in settings.`, fields: ['token'] };
    case 'missing_scope':
      return { message: `The Slack app is missing a scope${needed ? ` (${needed})` : ''}. Add it under OAuth & Permissions → Bot Token Scopes, reinstall the app, and copy the new token.`, fields: ['token'] };
    case 'not_in_channel':
      return { message: 'The Slack app isn\'t in the channel. In Slack, open the channel and type /invite @YourApp, then send again.', fields: ['channel'] };
    case 'channel_not_found':
      return { message: 'Slack couldn\'t find the channel, or the app can\'t see it. Choose the channel again in settings.', fields: ['channel'] };
    case 'is_archived':
      return { message: 'The Slack channel is archived. Choose another one in settings.', fields: ['channel'] };
    case 'restricted_action': case 'posting_to_channel_denied':
      return { message: 'Slack doesn\'t let the app post in this channel. Ask a workspace admin, or choose another channel.', fields: ['channel'] };
    case 'ratelimited':
      return { message: 'Slack is rate limiting the app. Wait a minute and send again.', fields: [] };
    default:
      return { message: `Slack returned ${code}.`, fields: [] };
  }
}

export function slack(options: SlackHandlerOptions = {}): Handler & {
  /** Posts a recorded flow as one message, with the video, step screenshots and flow.json in its thread. Throws SlackError. */
  fileFlow(f: SlackFlow, config: Record<string, unknown>): Promise<FlowFiled>;
  /** Posts a filed note's thread files again, after they failed. */
  retryAttachments(a: Annotation, config: Record<string, unknown>): Promise<AnnotationResult>;
} {
  const doFetch = options.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const retryDelay = options.retryDelayMs ?? 1000;
  const maxRetryAfter = options.maxRetryAfterMs ?? 30_000;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const toPng = options.toPng ?? (typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap === 'function' ? canvasPng : undefined);

  /** The screenshot as an image block can show it, or null to put it in the thread. */
  async function blockImage(a: Annotation): Promise<Blob | null> {
    const shot = a.screenshot?.dataUrl ? decodeDataUrl(a.screenshot.dataUrl) : null;
    if (!shot) return null;
    const blob = new Blob([shot.bytes as BlobPart], { type: shot.type });
    if (BLOCK_IMAGE.test(shot.type)) return blob;
    if (!toPng) return null;
    return toPng(blob).catch(() => null);
  }

  function settings(given: Record<string, unknown> | undefined): SlackConfig {
    const v = validateConfig(SLACK_CONFIG_SCHEMA, { ...options.config, ...given });
    if (!v.ok) throw new SlackError('settings', `Slack settings are incomplete: ${Object.values(v.errors).join(' ')}`, Object.keys(v.errors));
    return v.value as unknown as SlackConfig;
  }

  /** One Web API method, form-encoded (every method takes that), with rate limits waited out. */
  async function api<T>(token: string, method: string, args: Record<string, unknown> = {}): Promise<T> {
    const body = new URLSearchParams();
    for (const [k, v] of Object.entries(args)) if (v !== undefined) body.set(k, typeof v === 'string' ? v : JSON.stringify(v));
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await doFetch(`${API}/${method}`, {
          method: 'POST',
          // Never mix in the user's signed-in Slack session.
          credentials: 'omit',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
        });
      } catch (err) {
        throw new SlackError('network', `Couldn't reach Slack (${err instanceof Error ? err.message : String(err)}). Check your connection, and allow access when Chrome asks.`);
      }
      if (res.status === 429 && attempt < 3) {
        const wait = Math.min(maxRetryAfter, (Number(res.headers.get('retry-after')) || 1) * 1000);
        await sleep(wait);
        continue;
      }
      const data = (await res.json().catch(() => undefined)) as ({ ok?: boolean; error?: string; needed?: string } & T) | undefined;
      if (!data) throw new SlackError(String(res.status), `Slack returned HTTP ${res.status}.`);
      // Slack answers errors with HTTP 200 and ok: false.
      if (!data.ok) {
        const e = explain(data.error ?? 'unknown_error', data.needed);
        throw new SlackError(data.error ?? 'unknown_error', e.message, e.fields);
      }
      return data;
    }
  }

  /** Uploads one file; it stays private until shared (`complete`). */
  async function upload(token: string, name: string, blob: Blob, alt?: string): Promise<string> {
    const r = await api<{ upload_url: string; file_id: string }>(token, 'files.getUploadURLExternal', { filename: name, length: String(blob.size), ...(alt ? { alt_txt: truncate(alt, 1000) } : {}) });
    let res: Response;
    try {
      res = await doFetch(r.upload_url, { method: 'POST', credentials: 'omit', body: blob });
    } catch (err) {
      throw new SlackError('network', `Couldn't upload ${name} to Slack (${err instanceof Error ? err.message : String(err)}).`);
    }
    if (!res.ok) throw new SlackError(String(res.status), `Slack didn't take ${name} (HTTP ${res.status}).`);
    return r.file_id;
  }

  /** Finishes uploads: shared in a thread, or kept private for an image block. */
  async function complete(token: string, files: Array<{ id: string; title: string }>, share?: { channel: string; thread: string }): Promise<void> {
    await api(token, 'files.completeUploadExternal', { files, ...(share ? { channel_id: share.channel, thread_ts: share.thread } : {}) });
  }

  /** Uploads files into a message's thread, retried; true when all of them made it. */
  async function toThread(token: string, channel: string, thread: string, files: Array<{ name: string; blob: Blob }>, ids: string[]): Promise<boolean> {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const up: Array<{ id: string; title: string }> = [];
        for (const f of files) up.push({ id: await upload(token, f.name, f.blob), title: f.name });
        await complete(token, up, { channel, thread });
        ids.push(...up.map((u) => u.id));
        return true;
      } catch (err) {
        if (err instanceof SlackError && err.fields.length) return false;
        if (attempt < 2) await sleep(retryDelay * (attempt + 1));
      }
    }
    return false;
  }

  async function permalink(token: string, channel: string, ts: string): Promise<string> {
    try {
      return (await api<{ permalink: string }>(token, 'chat.getPermalink', { channel, message_ts: ts })).permalink;
    } catch {
      return `https://slack.com/archives/${channel}/p${ts.replace('.', '')}`;
    }
  }

  /**
   * Posts a message. With an image block, Slack may not have the new file ready yet
   * (invalid_blocks): wait and try again, then post without the image.
   */
  async function post(c: SlackConfig, text: string, withImage: Block[] | null, without: Block[]): Promise<{ channel: string; ts: string; inline: boolean }> {
    // The fallback text is mrkdwn too (notifications show it).
    const send = (blocks: Block[]) => api<{ channel: string; ts: string }>(c.token!, 'chat.postMessage', { channel: c.channel, text: escapeMrkdwn(text), blocks, unfurl_links: false, unfurl_media: false });
    if (withImage) {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const r = await send(withImage);
          return { ...r, inline: true };
        } catch (err) {
          if (!(err instanceof SlackError) || !/invalid_blocks|invalid_slack_file|file_not_found/.test(err.code)) throw err;
          if (attempt < 2) await sleep(retryDelay * (attempt + 1));
        }
      }
    }
    const r = await send(without);
    return { ...r, inline: false };
  }

  async function webhook(url: string, payload: unknown): Promise<void> {
    let res: Response;
    try {
      res = await doFetch(url, { method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    } catch (err) {
      throw new SlackError('network', `Couldn't reach Slack (${err instanceof Error ? err.message : String(err)}). Check your connection, and allow access when Chrome asks.`);
    }
    if (res.ok) return;
    const text = (await res.text().catch(() => '')).trim();
    if ([403, 404, 410].includes(res.status) || /invalid_token|no_service|no_team|team_disabled/.test(text)) {
      throw new SlackError(text || String(res.status), `Slack rejected the webhook URL (${text || res.status}). It may have been removed; add a new webhook in your Slack app and update it in settings.`, ['webhookUrl']);
    }
    if (/channel_is_archived|channel_not_found|action_prohibited/.test(text)) {
      throw new SlackError(text, `Slack couldn't post through the webhook (${text}). Add a new webhook for an open channel and update it in settings.`, ['webhookUrl']);
    }
    throw new SlackError(text || String(res.status), `Slack returned ${res.status}${text ? `: ${text}` : ''}.`);
  }

  function existing(a: Annotation): SlackLink | undefined {
    const l = a.extensions?.[LINK_KEY] as SlackLink | undefined;
    return l && ('ts' in l || 'webhook' in l) ? l : undefined;
  }

  function failure(err: unknown, total: number, done = 0): HandlerResult {
    const e = err instanceof SlackError ? err : new SlackError('error', err instanceof Error ? err.message : String(err));
    const prefix = done > 0 ? `Posted ${done} of ${total} notes, then: ` : '';
    return { ok: false, message: prefix + e.message, ...(e.fields.length ? { fix: 'settings' as const, fields: e.fields } : {}) };
  }

  /** The thread's files for a note: annotation.json, and the screenshot when the message couldn't show it. */
  function threadFiles(a: Annotation, inline: boolean): Array<{ name: string; blob: Blob }> {
    const out: Array<{ name: string; blob: Blob }> = [];
    const shot = !inline && a.screenshot?.dataUrl ? decodeDataUrl(a.screenshot.dataUrl) : null;
    if (shot) out.push({ name: `screenshot.${shot.ext}`, blob: new Blob([shot.bytes as BlobPart], { type: shot.type }) });
    out.push({ name: 'annotation.json', blob: new Blob([JSON.stringify(agentJson(a), null, 2)], { type: 'application/json' }) });
    return out;
  }

  async function sendBot(c: SlackConfig, a: Annotation, report: (r: AnnotationResult) => Promise<void>): Promise<boolean> {
    const title = issueTitle(a);
    // The screenshot goes in the message itself: uploaded privately, then shown with an image block.
    const image = await blockImage(a);
    let fileId: string | null = null;
    if (image) {
      try {
        fileId = await upload(c.token!, `screenshot.${image.type === 'image/jpeg' ? 'jpg' : image.type.slice(6)}`, image, `Screenshot: ${a.comment}`);
        await complete(c.token!, [{ id: fileId, title: 'Screenshot' }]);
      } catch (err) {
        if (err instanceof SlackError && err.fields.length) throw err;
        fileId = null;
      }
    }
    let m: Awaited<ReturnType<typeof post>>;
    try {
      m = await post(c, title, fileId ? noteBlocks(a, { fileId }) : null, noteBlocks(a));
    } catch (err) {
      // No message to hold the screenshot: don't leave it in the workspace (a retry uploads it again).
      if (fileId) await api(c.token!, 'files.delete', { file: fileId }).catch(() => {});
      throw err;
    }
    const url = await permalink(c.token!, m.channel, m.ts);
    const files = fileId ? [fileId] : [];
    const link: SlackLink = { channel: m.channel, ts: m.ts, url, files, inline: m.inline, attachments: 'pending' };
    // Saved before the thread's files, so a retry after any failure never posts a second message.
    await report({ id: a.id, ok: true, link: url, extensions: { [LINK_KEY]: link } });
    const ok = await toThread(c.token!, m.channel, m.ts, threadFiles(a, m.inline), files);
    await report({ id: a.id, ok: true, link: url, extensions: { [LINK_KEY]: { ...link, files, attachments: ok ? 'done' : 'failed' } } });
    return ok;
  }

  async function fileFlow(f: SlackFlow, raw: Record<string, unknown>): Promise<FlowFiled> {
    const c = settings(raw);
    if (c.connectWith !== BOT) {
      throw new SlackError('webhook', 'Recorded flows need the Bot token connection: an incoming webhook can\'t post the video. Switch to a bot token in Slack settings.', ['connectWith']);
    }
    const video: 'thread' | 'none' = f.video ? 'thread' : 'none';
    const text = `Recorded flow: ${flowTitle({ ...f, video: new Blob() } as FlowIssue)}`;
    const m = await post(c, text, null, flowBlocks(f, video));
    const url = await permalink(c.token!, m.channel, m.ts);
    const ids: string[] = [];
    const attached = f.video ? await toThread(c.token!, m.channel, m.ts, [{ name: f.fileName ?? 'flow.mp4', blob: f.video }], ids) : false;
    const extrasOk = await toThread(c.token!, m.channel, m.ts, flowFiles({ ...f, video: new Blob() } as FlowIssue), ids);
    const extras = extrasOk ? '' : ', but the step screenshots and flow.json couldn\'t be added to the thread';
    if (!f.video && f.replay && !f.filedAs) return { key: 'Slack', url, attached: extrasOk, message: extrasOk ? 'Posted the flow to Slack with the replay in the thread.' : 'Posted the flow to Slack, but the replay couldn\'t be added to the thread.' };
    if (!f.video) return { key: 'Slack', url, attached: false, message: `Posted the flow to Slack${f.filedAs ? `, linking ${f.filedAs.key} for the video` : ' without the video'}${extras}.` };
    if (!attached) return { key: 'Slack', url, attached: false, message: `Posted the flow to Slack, but the video (${megabytes(f.video.size)}) couldn't be added to the thread. Download it from the recording and post it by hand.` };
    return { key: 'Slack', url, attached: true, message: `Posted the flow to Slack with the video${extras}.` };
  }

  async function channels(c: SlackConfig): Promise<ConfigOption[]> {
    const out: ConfigOption[] = [];
    let cursor = '';
    for (let page = 0; page < 20; page++) {
      const r = await api<{ channels?: Array<{ id: string; name: string; is_member?: boolean; is_private?: boolean }>; response_metadata?: { next_cursor?: string } }>(
        c.token!, 'conversations.list', { types: 'public_channel,private_channel', exclude_archived: 'true', limit: '1000', ...(cursor ? { cursor } : {}) });
      for (const ch of r.channels ?? []) if (ch.is_member) out.push({ value: ch.id, label: `#${ch.name}${ch.is_private ? ' (private)' : ''}` });
      cursor = r.response_metadata?.next_cursor ?? '';
      if (!cursor) break;
    }
    if (!out.length) throw new SlackError('no_channels', 'The app isn\'t in any channel yet. In Slack, open the channel and type /invite @YourApp, then click Load.', ['channel']);
    return out.sort((a, b) => a.label.localeCompare(b.label));
  }

  return {
    name: 'slack',
    label: options.label ?? 'Send to Slack',
    schemaVersions: [1],
    twoWay: false,
    files: true,
    configSchema: SLACK_CONFIG_SCHEMA,

    async configOptions(field: string, raw: Record<string, unknown>): Promise<ConfigOption[]> {
      const c = { ...options.config, ...raw } as SlackConfig;
      if (field === 'channel') return channels(c);
      return [];
    },

    async checkConfig(raw: Record<string, unknown>): Promise<ConfigCheck> {
      const c = { connectWith: BOT, ...options.config, ...raw } as SlackConfig;
      try {
        if (c.connectWith === WEBHOOK) {
          if (!c.webhookUrl) return { ok: false, message: 'Fill in the webhook URL first.' };
          if (!/^https:\/\/hooks\.slack\.com\/(services|workflows|triggers)\//.test(c.webhookUrl.trim())) {
            return { ok: false, message: 'A Slack webhook URL starts with https://hooks.slack.com/services/.' };
          }
          // An empty message posts nothing: Slack answers "no_text" for a working webhook, and an error for a removed one.
          try { await webhook(c.webhookUrl.trim(), {}); } catch (err) {
            if (!(err instanceof SlackError) || err.fields.length || err.code === 'network') throw err;
          }
          return { ok: true, message: 'The webhook works. Notes will post as text, without screenshots.' };
        }
        if (!c.token) return { ok: false, message: 'Fill in the bot token first.' };
        if (!/^xoxb-/.test(c.token.trim())) return { ok: false, message: 'Use the Bot User OAuth Token: it starts with xoxb-.' };
        const me = await api<{ user?: string; team?: string }>(c.token.trim(), 'auth.test');
        return { ok: true, message: `Connected as ${me.user ?? 'the app'} in ${me.team ?? 'your workspace'}.` };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    },

    async send(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult> {
      let c: SlackConfig;
      try { c = settings(ctx.config); } catch (err) { return failure(err, batch.length); }
      const results: AnnotationResult[] = [];
      const report = async (r: AnnotationResult) => {
        const i = results.findIndex((x) => x.id === r.id);
        if (i >= 0) results[i] = r; else results.push(r);
        await ctx.onResult?.(r);
      };
      const fresh: Annotation[] = [];
      for (const a of batch) {
        // Already posted (e.g. a batch interrupted after the message): never post a second one.
        const l = existing(a);
        if (l) await report({ id: a.id, ok: true, ...('url' in l ? { link: l.url } : { filed: true }), extensions: { [LINK_KEY]: l } });
        else fresh.push(a);
      }
      let posted = 0;
      let threadFailures = 0;
      for (const a of fresh) {
        try {
          if (c.connectWith === WEBHOOK) {
            await webhook(c.webhookUrl!, { text: escapeMrkdwn(issueTitle(a)), blocks: noteBlocks(a, undefined, 'Posted by webhook, so without the screenshot'), unfurl_links: false, unfurl_media: false });
            await report({ id: a.id, ok: true, filed: true, extensions: { [LINK_KEY]: { webhook: true, at: new Date().toISOString() } satisfies SlackLink } });
          } else if (!(await sendBot(c, a, report))) {
            threadFailures++;
          }
          posted++;
        } catch (err) {
          const f = failure(err, fresh.length, posted);
          for (const rest of fresh.slice(fresh.indexOf(a))) if (!results.some((r) => r.id === rest.id)) results.push({ id: rest.id, ok: false, message: f.message! });
          return { ...f, results };
        }
      }
      const links = [...new Set(results.map((r) => r.link).filter((l): l is string => !!l))];
      const n = results.length;
      return {
        ok: true,
        links,
        results,
        message: `Posted ${n} note${n === 1 ? '' : 's'} to Slack.${threadFailures ? ` ${threadFailures} couldn't get annotation.json into the thread; open the note to retry.` : ''}`,
      };
    },

    fileFlow,

    /** Deletes the notes' messages and the files the app uploaded for them. A message already gone counts as deleted. */
    async unfile(batch: Annotation[], ctx: HandlerContext): Promise<HandlerResult> {
      let c: SlackConfig;
      try { c = settings(ctx.config); } catch (err) { return failure(err, batch.length); }
      const results: AnnotationResult[] = [];
      const byTs = new Map<string, { link: Extract<SlackLink, { ts: string }>; notes: Annotation[] }>();
      for (const a of batch) {
        const l = existing(a);
        if (!l || !('ts' in l)) { results.push({ id: a.id, ok: true }); continue; }
        const k = `${l.channel}|${l.ts}`;
        const hit = byTs.get(k) ?? { link: l, notes: [] };
        hit.notes.push(a);
        byTs.set(k, hit);
      }
      if (byTs.size && c.connectWith !== BOT) {
        const message = 'These notes were posted with a bot token. Switch Slack settings back to the bot token to delete their messages, or delete them in Slack.';
        for (const { notes } of byTs.values()) for (const a of notes) results.push({ id: a.id, ok: false, message });
        return { ok: false, results, message };
      }
      let deleted = 0;
      const errors: string[] = [];
      for (const { link, notes } of byTs.values()) {
        let message: string | undefined;
        try {
          await api(c.token!, 'chat.delete', { channel: link.channel, ts: link.ts });
          deleted++;
        } catch (err) {
          const e = err instanceof SlackError ? err : new SlackError('error', String(err));
          if (e.code === 'message_not_found' || e.code === 'channel_not_found') deleted++;
          else if (e.code === 'cant_delete_message') message = 'Slack didn\'t let the app delete the message. Delete it in Slack.';
          else message = `Couldn't delete the Slack message: ${e.message}`;
        }
        // The thread's files show as replies: deleting them removes those too.
        if (!message) for (const id of link.files) await api(c.token!, 'files.delete', { file: id }).catch(() => {});
        if (message) errors.push(message);
        for (const a of notes) results.push({ id: a.id, ok: !message, ...(message ? { message } : {}) });
      }
      const done = deleted ? `Deleted ${deleted} Slack message${deleted === 1 ? '' : 's'}.` : '';
      return { ok: errors.length === 0, results, message: [done, ...errors].filter(Boolean).join(' ') || 'Nothing to delete in Slack.' };
    },

    async retryAttachments(a: Annotation, raw: Record<string, unknown>): Promise<AnnotationResult> {
      const l = existing(a);
      if (!l || !('ts' in l)) return { id: a.id, ok: false, message: 'This note has no Slack message yet.' };
      let c: SlackConfig;
      try { c = settings(raw); } catch (err) { return { id: a.id, ok: false, message: (err as Error).message }; }
      if (c.connectWith !== BOT) return { id: a.id, ok: false, message: 'Switch Slack settings back to the bot token to add the files.' };
      const files = [...l.files];
      const ok = await toThread(c.token!, l.channel, l.ts, threadFiles(a, l.inline), files);
      return { id: a.id, ok: true, link: l.url, extensions: { [LINK_KEY]: { ...l, files, attachments: ok ? 'done' : 'failed' } }, ...(ok ? {} : { message: 'Couldn\'t add the files to the Slack thread.' }) };
    },
  };
}

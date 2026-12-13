// Improve in the service worker: picks the model tier, builds the prompt from the note,
// calls the model and reads its draft back. API keys stay in local storage and only go
// to the provider the user chose.

import { IMPROVE_SCHEMA, improveSystem, improveUser, parseImprove, type Annotation, type ImproveContext, type ImproveDraft } from '@agentic-ui/core';
import type { ImproveSettings } from '@agentic-ui/toolbar';
import { agentFromSessions, agentKey, agentName, agentPhrase, bridgeKey, pairedBridge, siteKey, type PairedBridge, type SiteSettings } from '../shared.js';
import { chromeAiStatus, hasPromptApi, runChromeAi } from './chrome-ai.js';
import {
  DEFAULT_OLLAMA, describeModel, IMPROVE_BRIDGE, IMPROVE_KEY, IMPROVE_SECRET_KEY, normalizeImprove, PROVIDERS, providerHosts,
  type ImproveConfig, type KeyProvider, type ResolvedModel,
} from './settings.js';

/** Runs Chrome's model in the offscreen document, for Chrome versions without it in service workers. */
export type OffscreenAi = (req: { system: string; user: string; image?: string; schema: unknown }) => Promise<string>;

const TIMEOUT_MS = 90_000;

async function load(): Promise<{ config: ImproveConfig; apiKey: string }> {
  const [sync, local] = await Promise.all([chrome.storage.sync.get(IMPROVE_KEY), chrome.storage.local.get(IMPROVE_SECRET_KEY)]);
  const secret = local[IMPROVE_SECRET_KEY] as { apiKey?: string } | undefined;
  return { config: normalizeImprove(sync[IMPROVE_KEY]), apiKey: secret?.apiKey ?? '' };
}

async function screenshotsOn(origin: string): Promise<boolean> {
  const s = (await chrome.storage.sync.get(siteKey(origin)))[siteKey(origin)] as SiteSettings | undefined;
  return s?.screenshots !== false;
}

/** Whether Chrome's model is ready: here, or (when the worker has no Prompt API) in the offscreen document. */
async function chromeReady(offscreenStatus: () => Promise<string>): Promise<boolean> {
  if (hasPromptApi()) return (await chromeAiStatus()) === 'available';
  // Asking the offscreen document opens one, so the answer is kept for a minute.
  if (!offscreenCheck || Date.now() - offscreenCheck.at > 60_000) {
    offscreenCheck = { at: Date.now(), ready: offscreenStatus().then((s) => s === 'available', () => false) };
  }
  return offscreenCheck.ready;
}
let offscreenCheck: { at: number; ready: Promise<boolean> } | null = null;

/** Checks Chrome's model again next time, e.g. after the settings page downloaded it. */
export function forgetChromeCheck(): void { offscreenCheck = null; }

async function hostAllowed(p: KeyProvider, ollamaUrl?: string): Promise<boolean> {
  const origins = providerHosts(p, ollamaUrl);
  return origins.length > 0 && chrome.permissions.contains({ origins }).catch(() => false);
}

/** The bridge Improve's coding agent is reached through: the site's own pairing, else the one paired for Improve. */
export async function improveBridge(origin: string): Promise<{ bridge: PairedBridge; key: string } | null> {
  for (const key of [origin, IMPROVE_BRIDGE]) {
    const bridge = key ? await pairedBridge(key) : null;
    if (bridge) return { bridge, key };
  }
  return null;
}

/** The model Improve would use now, or null for the form only. */
export async function resolveModel(origin: string, offscreenStatus: () => Promise<string>): Promise<{ model: ResolvedModel | null; config: ImproveConfig; apiKey: string }> {
  const { config, apiKey } = await load();
  const shots = await screenshotsOn(origin);
  const key = config.keyProvider;
  const keyReady = !!key && (PROVIDERS[key].needsKey ? !!apiKey : true) && (await hostAllowed(key, config.ollamaUrl));
  let kind: ResolvedModel['kind'] | null = null;
  let agent: string | undefined;
  switch (config.provider) {
    case 'none': break;
    case 'agent': {
      const b = await improveBridge(origin);
      if (b) { kind = 'agent'; agent = await agentName(b.key); }
      break;
    }
    case 'chrome': kind = (await chromeReady(offscreenStatus)) ? 'chrome' : null; break;
    case 'auto': kind = keyReady ? key! : (await chromeReady(offscreenStatus)) ? 'chrome' : null; break;
    default: kind = keyReady && key === config.provider ? key : null;
  }
  return { model: kind ? describeModel(kind, kind === 'agent' ? agent : kind === 'chrome' ? undefined : config.model, shots) : null, config, apiKey };
}

/** What the toolbar needs: the team's rules and the model, or null when ticket fields are off. */
export async function improveSettings(origin: string, offscreenStatus: () => Promise<string>): Promise<ImproveSettings | null> {
  const { model, config } = await resolveModel(origin, offscreenStatus);
  if (!config.form && !model) return null;
  // No model yet: the toolbar offers to connect one, unless the team chose no AI.
  return { rules: config.rules, model: model ? { label: model.label, privacy: model.privacy } : null, ...(!model && config.provider !== 'none' ? { connect: true } : {}) };
}

/**
 * Checks a key with the provider before Improve relies on it: lists the models, which
 * costs nothing. Uses the saved key when none is given. Returns a message for the user.
 */
export async function testKey(p: KeyProvider, given?: string, ollamaUrl?: string): Promise<{ ok: boolean; message: string }> {
  const apiKey = given?.trim() || (await load()).apiKey;
  const label = PROVIDERS[p].label;
  if (PROVIDERS[p].needsKey && !apiKey) return { ok: false, message: 'Paste the key first.' };
  const req: { url: string; headers: Record<string, string> } = {
    anthropic: { url: 'https://api.anthropic.com/v1/models?limit=1', headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' } },
    openai: { url: 'https://api.openai.com/v1/models', headers: { authorization: `Bearer ${apiKey}` } },
    gemini: { url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', headers: { 'x-goog-api-key': apiKey } },
    ollama: { url: `${ollamaUrl || DEFAULT_OLLAMA}/api/tags`, headers: {} },
  }[p];
  let res: Response;
  try {
    res = await fetch(req.url, { headers: req.headers, signal: AbortSignal.timeout(15_000) });
  } catch {
    return { ok: false, message: p === 'ollama' ? 'Couldn\'t reach Ollama. Check it\'s running, started with OLLAMA_ORIGINS=chrome-extension://*.' : `Couldn't reach ${label}. Check your connection.` };
  }
  if (res.ok) return { ok: true, message: `Connected to ${label}.` };
  if (res.status === 400 || res.status === 401 || res.status === 403) return { ok: false, message: `${label} didn't accept the key. Copy it again from ${label}'s site, with no spaces.` };
  if (res.status === 429) return { ok: false, message: `${label} accepted the key but is rate limiting it, or the account has no credit yet.` };
  return { ok: false, message: `${label} answered HTTP ${res.status}. Try again in a moment.` };
}

async function post(url: string, headers: Record<string, string>, body: unknown): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'TimeoutError') throw new Error('The model took too long to answer.');
    throw new Error(`Couldn't reach ${new URL(url).host}. Check your connection${url.includes('localhost') || url.includes('127.0.0.1') ? ' and that Ollama is running' : ''}.`);
  }
  const text = await res.text();
  let data: unknown = null;
  try { data = JSON.parse(text); } catch { /* not JSON */ }
  if (!res.ok) {
    const err = data as { error?: { message?: string } | string } | null;
    const msg = typeof err?.error === 'string' ? err.error : err?.error?.message;
    if (res.status === 401 || res.status === 403) throw new Error(`The API key was refused (HTTP ${res.status}). Check it in the extension settings.`);
    if (res.status === 429) throw new Error('The provider is rate limiting or out of credit. Try again shortly.');
    throw new Error(`The model answered HTTP ${res.status}${msg ? `: ${msg}` : ''}.`);
  }
  return data;
}

/** base64 and media type of a data: URL. */
function imagePart(dataUrl: string | undefined): { mediaType: string; data: string } | null {
  const m = dataUrl ? /^data:(image\/(?:png|jpeg|webp));base64,(.*)$/.exec(dataUrl) : null;
  return m ? { mediaType: m[1]!, data: m[2]! } : null;
}

async function callProvider(kind: KeyProvider, config: ImproveConfig, apiKey: string, system: string, user: string, image: string | undefined): Promise<string> {
  const model = config.model || PROVIDERS[kind].defaultModel;
  const img = imagePart(image);
  switch (kind) {
    case 'anthropic': {
      // Raw fetch like the extension's other connectors; the browser header allows a call from an extension with the user's own key.
      const d = await post('https://api.anthropic.com/v1/messages', {
        'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true',
      }, {
        model, max_tokens: 16000, system,
        output_config: { effort: 'low', format: { type: 'json_schema', schema: IMPROVE_SCHEMA } },
        messages: [{ role: 'user', content: [...(img ? [{ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } }] : []), { type: 'text', text: user }] }],
      }) as { content?: Array<{ type: string; text?: string }>; stop_reason?: string };
      if (d.stop_reason === 'refusal') throw new Error('The model declined to draft this note.');
      const text = (d.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('');
      if (!text) throw new Error(d.stop_reason === 'max_tokens' ? 'The model\'s answer was cut off.' : 'The model gave no answer.');
      return text;
    }
    case 'openai': {
      const d = await post('https://api.openai.com/v1/chat/completions', { authorization: `Bearer ${apiKey}` }, {
        model,
        response_format: { type: 'json_schema', json_schema: { name: 'ticket', strict: true, schema: IMPROVE_SCHEMA } },
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: [{ type: 'text', text: user }, ...(img ? [{ type: 'image_url', image_url: { url: image } }] : [])] },
        ],
      }) as { choices?: Array<{ message?: { content?: string; refusal?: string } }> };
      const m = d.choices?.[0]?.message;
      if (m?.refusal) throw new Error('The model declined to draft this note.');
      if (!m?.content) throw new Error('The model gave no answer.');
      return m.content;
    }
    case 'gemini': {
      const d = await post(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { 'x-goog-api-key': apiKey }, {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }, ...(img ? [{ inlineData: { mimeType: img.mediaType, data: img.data } }] : [])] }],
        generationConfig: { responseMimeType: 'application/json' },
      }) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
      const text = d.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('');
      if (!text) throw new Error('The model gave no answer.');
      return text;
    }
    case 'ollama': {
      const d = await post(`${config.ollamaUrl || DEFAULT_OLLAMA}/api/chat`, {}, {
        model, stream: false, format: IMPROVE_SCHEMA,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user, ...(img ? { images: [img.data] } : {}) }],
      }) as { message?: { content?: string } };
      if (!d.message?.content) throw new Error('Ollama gave no answer.');
      return d.message.content;
    }
  }
}

/** Drafts a note's ticket fields. Throws a message for the toolbar when there is no model or the call fails. */
export async function improveNote(
  origin: string, note: Annotation, ctx: Pick<ImproveContext, 'flowSteps' | 'clarified'>,
  offscreen: { status(): Promise<string>; run: OffscreenAi },
): Promise<ImproveDraft> {
  const { model, config, apiKey } = await resolveModel(origin, offscreen.status);
  if (!model) throw new Error('No model is set up for Improve. Choose one in the extension settings, under Ticket fields.');
  // Sites with screenshots turned off never send one to a model.
  const image = (await screenshotsOn(origin)) ? note.screenshot?.dataUrl : undefined;
  const full: ImproveContext = { rules: config.rules, ...(ctx.flowSteps?.length ? { flowSteps: ctx.flowSteps } : {}), ...(ctx.clarified ? { clarified: ctx.clarified, noQuestion: true } : {}) };
  const system = improveSystem(full);
  const user = improveUser(note, full);
  const text = model.kind === 'chrome'
    ? (hasPromptApi() ? await runChromeAi({ system, user, image, schema: IMPROVE_SCHEMA }) : await offscreen.run({ system, user, image, schema: IMPROVE_SCHEMA }))
    : model.kind === 'agent'
      ? await draftWithAgent(origin, { system, user, image, comment: note.comment, page: note.page.url })
      : await callProvider(model.kind, config, apiKey, system, user, image);
  return parseImprove(text, note, full, model.label);
}

// ---- The coding agent: a ticket draft through the agentic-ui bridge ----

/** How long Improve waits for the agent. Agents that can't be pushed to only see the request when they next use the bridge's tools. */
const AGENT_WAIT_MS = 5 * 60_000;

/** The bridge's answer to a call, or an error worded for the tester. */
async function bridgeCall<T>(b: PairedBridge, method: string, path: string, body?: unknown, timeoutMs = 10_000): Promise<{ status: number; data: T }> {
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${b.port}${path}`, {
      method, headers: { 'x-agentic-ui-token': b.token, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error(`Couldn't reach the agentic-ui bridge for ${b.project || 'your project'}. Start your coding agent in that folder (Claude Code with the agentic-ui plugin), then try again.`);
  }
  const data = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, data };
}

/** Asks the paired agent session to draft the ticket and waits for its JSON. */
async function draftWithAgent(origin: string, req: { system: string; user: string; image?: string; comment: string; page: string }): Promise<string> {
  const found = await improveBridge(origin);
  if (!found) throw new Error('No coding agent is paired for Improve. Pair one under Settings → Connect AI.');
  const { bridge: b, key } = found;
  const where = b.project ? ` in ${b.project}` : '';
  const made = await bridgeCall<{ id?: string; agent?: string; error?: string }>(b, 'POST', '/drafts', { ...req, schema: IMPROVE_SCHEMA });
  if (made.status === 401 || made.status === 403) throw new Error('The bridge no longer accepts this pairing. Pair again under Settings → Connect AI.');
  if (made.status === 404) throw new Error('This bridge is too old to draft tickets. Update the agentic-ui plugin (in Claude Code: /plugin, then update agentic-ui) and restart the agent.');
  if (made.status === 409) throw new Error(`No coding agent session is running${where}. Start Claude Code with the agentic-ui plugin there (or your other agent), then try again.`);
  if (made.status !== 200 || !made.data.id) throw new Error(`The bridge answered HTTP ${made.status}${made.data.error ? `: ${made.data.error}` : ''}.`);
  const id = made.data.id;
  let name = made.data.agent || (await agentName(key));
  if (made.data.agent) await chrome.storage.local.set({ [agentKey(key)]: made.data.agent });
  const deadline = Date.now() + AGENT_WAIT_MS;
  while (Date.now() < deadline) {
    const r = await bridgeCall<{ state?: string; text?: string; error?: string; agent?: string }>(b, 'GET', `/drafts/${encodeURIComponent(id)}?timeout=25`, undefined, 35_000);
    if (r.status === 404) throw new Error('The bridge restarted before the agent answered. Try again.');
    if (r.data.agent) name = r.data.agent;
    if (r.data.state === 'done' && r.data.text) return r.data.text;
    if (r.data.state === 'failed') throw new Error(`${agentPhrase(name).replace(/^y/, 'Y')} didn't draft it: ${r.data.error ?? 'no reason given'}`);
  }
  await bridgeCall(b, 'DELETE', `/drafts/${encodeURIComponent(id)}`).catch(() => {});
  const pull = name !== 'Claude Code';
  throw new Error(`${agentPhrase(name).replace(/^y/, 'Y')} didn't answer in 5 minutes.${pull ? ' Agents other than Claude Code only see requests when they use the agentic-ui tools: ask it to "watch for ticket requests" and try again.' : ' Check that Claude Code was started with the agentic-ui channel.'}`);
}

/** What the Connect AI page shows for the coding agent: the pairing and whether a session is running. */
export async function improveAgentStatus(): Promise<{ paired: boolean; project?: string; agent?: string; connected: boolean; current: boolean }> {
  const b = await pairedBridge(IMPROVE_BRIDGE);
  if (!b) return { paired: false, connected: false, current: false };
  const out = { paired: true, project: b.project, connected: false, current: false };
  try {
    const health = await bridgeCall<{ api?: number }>(b, 'GET', '/health', undefined, 3000);
    const feed = await bridgeCall<{ sessions?: Array<{ agent?: string; connected: boolean }> }>(b, 'GET', '/feed', undefined, 3000);
    const sessions = feed.data.sessions ?? [];
    const last = await agentName(IMPROVE_BRIDGE);
    const agent = agentFromSessions(sessions, last);
    if (agent !== last) await chrome.storage.local.set({ [agentKey(IMPROVE_BRIDGE)]: agent });
    return { ...out, agent, connected: sessions.some((x) => x.connected), current: (health.data.api ?? 0) >= 8 };
  } catch {
    return out;
  }
}

/** Forgets the pairing Improve uses. */
export async function unpairImproveAgent(): Promise<void> {
  await chrome.storage.local.remove([bridgeKey(IMPROVE_BRIDGE), agentKey(IMPROVE_BRIDGE)]);
}

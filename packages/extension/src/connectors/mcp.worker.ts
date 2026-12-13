import { agentJson, applyResult, flowNote, flowNoteId, toMarkdown, type Annotation, type AskAnswer, type SessionFeed } from '@agentic-ui/core';
import { mcp } from '@agentic-ui/handler-mcp';
import type { FlowFileReply } from '../flow/messages.js';
import { flowReplayEvents, flowVideo, getFlow, putFlow, videoless, type FlowRecord } from '../flow/store.js';
import { RRWEB_VERSION } from '../flow/replay.js';
import { agentFromSessions, agentKey, agentName, agentPhrase, agentShort, bridgeKey, pairedBridge, siteSettings, type PairedBridge } from '../shared.js';
import type { ActionContext, ConnectorWorker } from './types.js';

async function bridgeFor(origin: string): Promise<PairedBridge> {
  const b = await pairedBridge(origin);
  if (!b) throw new Error(`This site isn't paired with a coding agent's bridge. In Claude Code run \`/agentic-ui:pair\` in the project, or for another agent \`node ~/.agentic-ui/bin/bridge.mjs pair\`, and enter the code in the extension's settings.`);
  return b;
}

/** "Start Codex in the project…": what to start when the bridge doesn't answer. */
async function startHint(origin: string): Promise<string> {
  const name = await agentName(origin);
  return name === 'Claude Code' ? 'Start Claude Code in the project with the agentic-ui plugin.' : `Start ${name === 'Coding agent' ? 'your coding agent' : name} in the project.`;
}

/** Keeps the site's agent name (for labels) in step with the sessions the bridge sees. */
async function rememberAgent(origin: string, feed: Pick<SessionFeed, 'sessions'>): Promise<string> {
  const key = agentKey(origin);
  const last = (await chrome.storage.local.get(key))[key] as string | undefined;
  const name = agentFromSessions(feed.sessions, last);
  if (name !== last) await chrome.storage.local.set({ [key]: name });
  return name;
}

/** A call to the paired bridge for the side panel's agent tab. Errors carry the bridge's message. */
async function bridgeCall<T>(origin: string, method: string, path: string, body?: unknown): Promise<T> {
  const b = await bridgeFor(origin);
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${b.port}${path}`, {
      method,
      headers: { 'x-agentic-ui-token': b.token, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    throw new Error(`Couldn't reach the bridge. ${await startHint(origin)}`);
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? `The bridge returned HTTP ${res.status}.`);
  return data;
}

const handlerFor = (b: PairedBridge) => mcp({ port: b.port, token: b.token }, { events: false });

/** The bridge API that saves a flow's video in the project. */
const FLOW_VIDEO_API = 5;

/**
 * Saves the flow's video in the project through the bridge. Returns its path, or why
 * it wasn't saved (an older bridge, or the upload failed); the flow is sent either way.
 */
async function saveVideo(b: PairedBridge, flow: FlowRecord): Promise<{ file: string } | { why: string }> {
  const video = await flowVideo(flow.id);
  if (!video) return { why: 'The video is no longer in the browser, so the agent gets the flow without it.' };
  const base = `http://127.0.0.1:${b.port}`;
  try {
    const health = await fetch(`${base}/health`, { headers: { 'x-agentic-ui-token': b.token }, signal: AbortSignal.timeout(3000) });
    const api = ((await health.json().catch(() => ({}))) as { api?: number }).api ?? 0;
    if (api < FLOW_VIDEO_API) return { why: 'This project\'s bridge is too old to take the video: update the agentic-ui plugin (or run setup again) and restart your coding agent to send it too.' };
    const res = await fetch(`${base}/flows/${encodeURIComponent(flow.id)}/video`, {
      method: 'POST',
      headers: { 'x-agentic-ui-token': b.token, 'content-type': flow.mimeType.split(';')[0]! },
      body: video,
      signal: AbortSignal.timeout(120_000),
    });
    const data = (await res.json().catch(() => ({}))) as { file?: string; error?: string };
    if (!res.ok || !data.file) return { why: `The video wasn't saved (${data.error ?? `HTTP ${res.status}`}), so the agent gets the flow without it.` };
    return { file: data.file };
  } catch {
    return { why: 'The video couldn\'t be sent, so the agent gets the flow without it.' };
  }
}

/** The bridge API that saves a flow's replay. */
const FLOW_REPLAY_API = 7;

/**
 * Saves flow.json with the replay's DOM events in the project, for the agent's inspect_flow
 * tool. Nothing when the flow is video only; otherwise its path, or why it wasn't saved.
 */
async function saveReplay(b: PairedBridge, flow: FlowRecord, steps: Annotation[], env: string | undefined): Promise<{ file: string } | { why: string } | null> {
  if (!flow.replay) return null;
  const events = await flowReplayEvents(flow.id).catch(() => null);
  if (!events?.length) return { why: 'The replay recorded nothing, so the agent gets the video only.' };
  const base = `http://127.0.0.1:${b.port}`;
  try {
    const health = await fetch(`${base}/health`, { headers: { 'x-agentic-ui-token': b.token }, signal: AbortSignal.timeout(3000) });
    const api = ((await health.json().catch(() => ({}))) as { api?: number }).api ?? 0;
    if (api < FLOW_REPLAY_API) return { why: 'This project\'s bridge is too old to take the replay: update the agentic-ui plugin and restart your coding agent to send it too.' };
    const body = JSON.stringify({
      flow: {
        page: flow.page, startedAt: new Date(flow.startedAt).toISOString(), durationMs: flow.durationMs,
        size: { width: flow.width, height: flow.height }, env, counts: flow.counts,
      },
      steps: steps.map((a) => agentJson(a, true)),
      events: flow.events ?? [],
      replay: { format: 'rrweb', version: RRWEB_VERSION, events },
    });
    const res = await fetch(`${base}/flows/${encodeURIComponent(flow.id)}/replay`, {
      method: 'POST',
      headers: { 'x-agentic-ui-token': b.token, 'content-type': 'application/json' },
      body,
      signal: AbortSignal.timeout(120_000),
    });
    const data = (await res.json().catch(() => ({}))) as { file?: string; error?: string };
    if (!res.ok || !data.file) return { why: `The replay wasn't saved (${data.error ?? `HTTP ${res.status}`}), so the agent gets the video only.` };
    return { file: data.file };
  } catch {
    return { why: 'The replay couldn\'t be sent, so the agent gets the video only.' };
  }
}

/** Sends a recorded flow to the coding agent: one annotation for the flow, its steps with it, and the video saved in the project. */
async function fileFlow(ctx: ActionContext, { id, title, description, steps: stepIds }: Record<string, unknown>): Promise<FlowFileReply> {
  const flow = await getFlow(String(id));
  if (!flow) return { ok: false, message: 'The recording is gone. Record the flow again.' };
  if (flow.claude) return { ok: true, message: `Already sent to ${agentPhrase(await agentName(ctx.origin))}.`, recordingKept: true };
  let b: PairedBridge;
  try { b = await bridgeFor(ctx.origin); } catch (err) { return { ok: false, message: (err as Error).message, fix: 'settings' }; }
  const handler = handlerFor(b);
  if (!(await handler.available!())) return { ok: false, message: `Couldn't reach the bridge. ${await startHint(ctx.origin)}` };
  const steps = (await Promise.all((Array.isArray(stepIds) ? stepIds : []).map((s) => ctx.note(String(s)))))
    .filter((a): a is Annotation => !!a && a.flow?.id === flow.id)
    .sort((a, b) => a.flow!.step - b.flow!.step);
  // A replay made from the kept minutes, or a flow recorded in Firefox, has no video to save.
  const saved = videoless(flow) ? null : await saveVideo(b, flow);
  const env = (await siteSettings(ctx.origin)).env;
  const replay = await saveReplay(b, flow, steps, env);
  const note = flowNote({
    id: flow.id, title: String(title ?? ''), description: String(description ?? ''),
    page: flow.page, startedAt: new Date(flow.startedAt).toISOString(), ...(flow.durationMs !== undefined ? { durationMs: flow.durationMs } : {}),
    size: { width: flow.width, height: flow.height }, ...(env ? { env } : {}),
    steps, events: flow.events ?? [], ...(flow.counts ? { counts: flow.counts } : {}),
    ...(saved && 'file' in saved ? { video: saved.file } : {}),
    ...(replay && 'file' in replay ? { replay: replay.file } : {}),
  });
  // The steps first, so the flow's annotation arrives with them already there.
  const r = await handler.send([...steps, note], { config: {}, toMarkdown });
  if (!r.ok) return { ok: false, message: r.message ?? `The bridge didn't take the flow for ${agentPhrase(await agentName(ctx.origin))}.` };
  for (const a of steps) await ctx.updateNote(a.id, (n) => applyResult(n, handler, { ok: true }));
  await putFlow({ ...flow, claude: { note: flowNoteId(flow.id) } });
  const n = steps.length;
  const message = [
    `Sent the flow to ${agentPhrase(await agentName(ctx.origin))}${n ? ` with its ${n} step${n === 1 ? '' : 's'}` : ''}.`,
    ...(saved ? ['file' in saved ? `The video is in the project at ${saved.file}.` : saved.why] : []),
    ...(replay ? ['file' in replay ? `The replay is at ${replay.file}.` : replay.why] : []),
  ].join(' ');
  return { ok: true, message, recordingKept: true };
}

/** Redeems a pairing code; `origin` is the site, or IMPROVE_BRIDGE for Improve's own pairing. */
export async function pair(origin: string, code: string): Promise<{ ok: true; project: string } | { ok: false; message: string }> {
  const m = /^\s*(\d{2,5})-(\d{6})\s*$/.exec(code);
  if (!m) return { ok: false, message: 'Enter the code exactly as `agentic-ui pair` printed it, for example 47213-583914.' };
  const port = Number(m[1]);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/pair/complete`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: code.trim() }),
    });
    const data = (await res.json().catch(() => ({}))) as { token?: string; project?: string; error?: string };
    if (!res.ok || !data.token) return { ok: false, message: data.error ? `The bridge said: ${data.error}.` : `The bridge returned HTTP ${res.status}.` };
    const bridge: PairedBridge = { port, token: data.token, project: data.project ?? '' };
    await chrome.storage.local.set({ [bridgeKey(origin)]: bridge });
    return { ok: true, project: bridge.project };
  } catch {
    return { ok: false, message: `Couldn't reach a bridge on port ${port}. Is \`agentic-ui pair\` still running in the project?` };
  }
}

export const mcpWorker: ConnectorWorker = {
  name: 'mcp',
  create: async (origin) => handlerFor(await bridgeFor(origin ?? '')),
  async available(ctx) {
    const b = await pairedBridge(ctx.origin);
    return !!b && (await handlerFor(b).available!());
  },
  actions: {
    'file-flow': fileFlow,
    sync: async (ctx, { ids }) => handlerFor(await bridgeFor(ctx.origin)).sync!(ids as string[]),
    'stream-url': async (ctx) => {
      const b = await bridgeFor(ctx.origin);
      const res = await fetch(`http://127.0.0.1:${b.port}/stream-token`, { method: 'POST', headers: { 'x-agentic-ui-token': b.token } });
      if (!res.ok) throw new Error(`bridge returned HTTP ${res.status}`);
      return ((await res.json()) as { url: string }).url;
    },
    // From the pin (with askId) or the side panel (the note's current question).
    answer: async (ctx, { id, askId, text, behavior }) => {
      const noteId = String(id ?? '');
      const ask = (await ctx.note(noteId))?.ask;
      const answer: AskAnswer = {
        askId: typeof askId === 'string' ? askId : ask?.id ?? '',
        ...(typeof text === 'string' ? { text } : {}),
        ...(behavior === 'allow' || behavior === 'deny' ? { behavior: behavior as 'allow' | 'deny' } : {}),
      };
      try {
        await handlerFor(await bridgeFor(ctx.origin)).answer!(noteId, answer);
      } catch (err) {
        // Answered in the terminal, or the note was closed: drop the stale question.
        if (err instanceof Error && /no longer waiting/.test(err.message)) await ctx.updateNote(noteId, ({ ask: _, ...rest }) => rest);
        throw err;
      }
      await ctx.updateNote(noteId, ({ ask: _, ...rest }) => rest);
      return { ok: true, message: answer.behavior === 'deny' ? 'Denied.' : answer.behavior === 'allow' ? 'Allowed.' : `Answer sent to ${agentPhrase(agentShort(await agentName(ctx.origin)))}.` };
    },
    // A follow-up on a sent note, from its pin or the side panel. The stored note gets the new thread right away.
    followup: async (ctx, { id, text }) => {
      const noteId = String(id ?? '');
      const u = await handlerFor(await bridgeFor(ctx.origin)).followUp!(noteId, String(text ?? ''));
      await ctx.updateNote(noteId, (a) => ({ ...a, status: u.status, ...(u.thread ? { thread: u.thread } : {}) }));
      return { ...u, ok: true, message: `Follow-up sent to ${agentPhrase(agentShort(await agentName(ctx.origin)))}.` };
    },
    // The side panel's agent tab: the session feed, permission verdicts and messages.
    feed: async (ctx) => {
      const feed = await bridgeCall<SessionFeed>(ctx.origin, 'GET', '/feed').catch((err: Error) => {
        // A daemon from before the session feed, still running for the project.
        if (err.message === 'not found') throw new Error('This project\'s bridge is an older version. Update the agentic-ui plugin (or run setup again), then restart your coding agent in the project.');
        throw err;
      });
      await rememberAgent(ctx.origin, feed);
      return feed;
    },
    /** Which agent the site's bridge talks to now, e.g. "Codex", for the toolbar's labels. Never throws. */
    'agent-name': async (ctx) => {
      if (!(await pairedBridge(ctx.origin))) return agentName(ctx.origin);
      try { return await rememberAgent(ctx.origin, await bridgeCall<SessionFeed>(ctx.origin, 'GET', '/feed')); } catch { return agentName(ctx.origin); }
    },
    permission: async (ctx, { requestId, behavior }) => {
      if (behavior !== 'allow' && behavior !== 'deny') throw new Error('behavior must be allow or deny');
      await bridgeCall(ctx.origin, 'POST', `/permissions/${encodeURIComponent(String(requestId ?? ''))}`, { behavior });
      return { ok: true };
    },
    say: async (ctx, { text, session }) => {
      await bridgeCall(ctx.origin, 'POST', '/messages', { text: String(text ?? ''), ...(typeof session === 'string' ? { session } : {}) });
      return { ok: true };
    },
    pair: (ctx, { code }) => pair(ctx.origin, String(code ?? '')),
    // The next bridge may serve another agent: forget this one's name too.
    unpair: async (ctx) => { await chrome.storage.local.remove([bridgeKey(ctx.origin), agentKey(ctx.origin)]); return true; },
  },
};

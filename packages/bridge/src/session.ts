import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { flowNoteData, type Annotation, type AnnotationStatus, type AskAnswer, type FlowFile, type PendingAsk } from '@agentic-ui/core';
import type { DaemonClient } from './client.js';
import type { DraftRequest, SessionEvent, WatchResult } from './server.js';

/** How long ask_developer waits for the answer before handing it to the inbox. */
export const ASK_WAIT_SECONDS = 600;

/** A tool approval prompt from the agent, to show on the note being worked on. */
export interface PermissionPrompt {
  request_id: string;
  tool_name: string;
  description?: string;
  input_preview?: string;
}

/** How an ask_developer question ended. */
export type AskOutcome =
  | { kind: 'answered'; text: string }
  /** The note was closed before the developer answered. */
  | { kind: 'withdrawn' }
  /** Stopped waiting; the question stays on the pin and a later answer goes to the session's inbox. */
  | { kind: 'later' };

/** What the daemon pushes to one session: new notes, and the developer's answers, messages and verdicts. */
export interface SessionEvents { annotations: Annotation[]; inbox: SessionEvent[] }

export interface ImageContent { type: 'image'; data: string; mimeType: string }

const MIME: Record<string, string> = { webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg' };

/**
 * One agent session on the bridge, whatever the agent. Every driver works through this:
 * it holds the session's id and wraps the daemon's HTTP API in what an agent does with notes.
 */
export class BridgeSession {
  private watchCursor: number | undefined;

  constructor(
    readonly client: DaemonClient,
    readonly id: string = randomUUID(),
    /** The driver's label, e.g. "Claude Code"; shown in the side panel. */
    readonly agent?: string,
  ) {}

  get root(): string { return this.client.root; }

  private path(suffix = ''): string { return `/sessions/${encodeURIComponent(this.id)}${suffix}`; }

  /** The agent connected; `client` is its name and version, e.g. "claude-code 2.1.4". */
  async hello(client?: string, agent?: string): Promise<void> {
    // `agent` names an agent the driver only learns from the handshake (the generic MCP driver).
    const name = agent ?? this.agent;
    await this.client.call('POST', this.path(), { ...(client ? { client } : {}), ...(name ? { agent: name } : {}) });
  }

  /** The agent went away: its notes and the developer's messages go to the next session. Never throws. */
  async close(): Promise<void> {
    await this.client.call('POST', this.path('/close'), undefined, 2000).catch(() => {});
  }

  /** Notes not resolved or dismissed yet. */
  async pending(): Promise<Annotation[]> {
    return (await this.client.call<{ annotations: Annotation[] }>('GET', '/annotations?status=pending,acknowledged')).annotations;
  }

  async get(id: string): Promise<Annotation> {
    return (await this.client.call<{ annotation: Annotation }>('GET', `/annotations/${encodeURIComponent(id)}`)).annotation;
  }

  /** A flow's replay file (flow.json with rrweb events) saved in the project, parsed; null when it has none. */
  flowReplay(a: Annotation): FlowFile | null {
    const file = flowNoteData(a)?.replay;
    if (typeof file !== 'string') return null;
    const abs = path.resolve(this.root, file);
    if (!abs.startsWith(path.resolve(this.root) + path.sep)) return null; // stay inside the project
    try {
      return JSON.parse(readFileSync(abs, 'utf8')) as FlowFile;
    } catch {
      return null;
    }
  }

  /** The screenshot the bridge saved for a note, or null. */
  screenshot(a: Annotation): ImageContent | null {
    return this.image((a.extensions?.bridge as { screenshot?: { file?: unknown } } | undefined)?.screenshot?.file);
  }

  /** Screenshots taken after the first (New screenshot), oldest first. */
  moreScreenshots(a: Annotation): ImageContent[] {
    const more = (a.extensions?.bridge as { more?: Array<{ file?: unknown }> } | undefined)?.more;
    return (Array.isArray(more) ? more : []).map((m) => this.image(m?.file)).filter((x): x is ImageContent => !!x);
  }

  private image(file: unknown): ImageContent | null {
    if (typeof file !== 'string') return null;
    const abs = path.resolve(this.root, file);
    if (!abs.startsWith(path.resolve(this.root) + path.sep)) return null; // stay inside the project
    const mimeType = MIME[path.extname(abs).slice(1)];
    if (!mimeType) return null;
    try {
      return { type: 'image', data: readFileSync(abs).toString('base64'), mimeType };
    } catch {
      return null;
    }
  }

  /** Waits up to `seconds` for new notes. Each call carries on from the last, so nothing is missed in between. */
  async watch(seconds: number): Promise<Annotation[]> {
    const after = this.watchCursor !== undefined ? `&after=${this.watchCursor}` : '';
    // Wakes early when something arrives for this session (a message, a ticket request); the tool result carries it.
    const { annotations, cursor } = await this.client.call<WatchResult>('GET', `/watch?timeout=${seconds}${after}&wake=${encodeURIComponent(this.id)}`, undefined, (seconds + 5) * 1000);
    this.watchCursor = cursor;
    return annotations;
  }

  /** Throws a 409 BridgeError when another session owns the note, or it is already closed. */
  async setStatus(id: string, status: AnnotationStatus, reply?: string): Promise<Annotation> {
    const body = { status, session: this.id, ...(reply !== undefined ? { reply } : {}) };
    return (await this.client.call<{ annotation: Annotation }>('POST', `/annotations/${encodeURIComponent(id)}/status`, body)).annotation;
  }

  /**
   * Puts a question on the note's pin and waits up to `waitSeconds` for the answer.
   * Throws a 409 BridgeError when the note is closed or another session owns it.
   */
  async ask(id: string, question: string, options?: string[], signal?: AbortSignal, waitSeconds = ASK_WAIT_SECONDS): Promise<AskOutcome> {
    const { ask } = await this.client.call<{ ask: PendingAsk }>('POST', `/annotations/${encodeURIComponent(id)}/ask`, { session: this.id, question, ...(options ? { options } : {}) });
    const deadline = Date.now() + waitSeconds * 1000;
    try {
      while (Date.now() < deadline && !signal?.aborted) {
        const wait = Math.max(1, Math.min(50, Math.ceil((deadline - Date.now()) / 1000)));
        const r = await this.client.call<{ answer: AskAnswer | null; open: boolean }>('GET', `/asks/${encodeURIComponent(ask.id)}?timeout=${wait}`, undefined, (wait + 5) * 1000, signal);
        if (r.answer?.text !== undefined) return { kind: 'answered', text: r.answer.text };
        if (!r.open) return { kind: 'withdrawn' };
      }
    } catch (err) {
      if (!signal?.aborted) console.error(`[agentic-ui] ask_developer: ${err instanceof Error ? err.message : String(err)}`);
    }
    // Stop waiting here; a later answer goes to the session's inbox.
    const r = await this.client.call<{ answer: AskAnswer | null }>('POST', `/asks/${encodeURIComponent(ask.id)}/detach`).catch(() => ({ answer: null }));
    return r.answer?.text !== undefined ? { kind: 'answered', text: r.answer.text } : { kind: 'later' };
  }

  /** What a ticket draft request asks for (get_ticket_request). Throws a 410 BridgeError when it already ended. */
  async ticketRequest(id: string): Promise<DraftRequest> {
    return (await this.client.call<{ request: DraftRequest }>('GET', `/drafts/${encodeURIComponent(id)}/request?session=${encodeURIComponent(this.id)}`)).request;
  }

  /** Hands a drafted ticket (JSON text) back to the tester, or says why there is none. */
  async submitTicket(id: string, answer: { text: string } | { error: string }): Promise<void> {
    await this.client.call('POST', `/drafts/${encodeURIComponent(id)}/result`, { ...answer, session: this.id });
  }

  /** A message to the developer, shown in the side panel. */
  async reply(text: string): Promise<void> {
    await this.client.call('POST', this.path('/messages'), { text });
  }

  /** A one-time code that pairs the Chrome extension with this project's bridge. */
  async pairingCode(): Promise<string> {
    return (await this.client.call<{ code: string }>('POST', '/pair/start')).code;
  }

  /** Shows the agent's tool approval prompt in the browser; the verdict comes back in the inbox. */
  async relayPermission(prompt: PermissionPrompt): Promise<void> {
    await this.client.call('POST', '/permissions', { session: this.id, ...prompt });
  }

  /**
   * Takes what the developer sent this session since the last call (messages, follow-ups,
   * answers that came after ask_developer stopped waiting), for drivers that can't push.
   * Until then it waits in the daemon, and goes to the next session if this one ends.
   */
  async inbox(): Promise<SessionEvent[]> {
    return (await this.client.call<{ inbox: SessionEvent[] }>('POST', this.path('/inbox'))).inbox;
  }

  /** Receives what the daemon pushes to this session, for drivers whose agent can take pushed events. */
  listen(onEvents: (events: SessionEvents) => Promise<void>, opts: { retryMs?: number } = {}): { stop(): void } {
    return pollEvents(this.client, { ...opts, session: this.id }, onEvents);
  }
}

/**
 * Long-polls the daemon for new notes and, with a session, that session's inbox. The next
 * poll's cursor tells the daemon the last batch arrived, so `onEvents` must finish delivering
 * it before returning; if it throws, the batch is not confirmed.
 */
export function pollEvents(
  client: DaemonClient,
  opts: { session?: string; retryMs?: number },
  onEvents: (events: SessionEvents) => Promise<void>,
): { stop(): void } {
  const session = opts.session ? `&session=${encodeURIComponent(opts.session)}` : '';
  const abort = new AbortController();
  void (async () => {
    let cursor: number | undefined;
    while (!abort.signal.aborted) {
      try {
        const after = cursor !== undefined ? `&after=${cursor}` : '';
        const result = await client.call<WatchResult>('GET', `/watch?timeout=50${after}${session}`, undefined, 55_000, abort.signal);
        if (result.annotations.length > 0 || result.inbox?.length) await onEvents({ annotations: result.annotations, inbox: result.inbox ?? [] });
        if (typeof result.cursor === 'number') cursor = result.cursor;
      } catch (err) {
        if (abort.signal.aborted) return;
        console.error(`[agentic-ui] events: ${err instanceof Error ? err.message : String(err)}`);
        await new Promise((r) => setTimeout(r, opts.retryMs ?? 2000));
      }
    }
  })();
  return { stop: () => abort.abort() };
}

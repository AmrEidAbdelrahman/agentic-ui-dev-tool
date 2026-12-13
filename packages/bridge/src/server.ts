import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { createWriteStream, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { Annotation, AnnotationStatus, AskAnswer, PendingAsk, SessionFeedEntry, SessionFeedEvent, SessionInfo, StatusUpdate, ThreadMessage } from '@agentic-ui/core';
import type { StackFrame } from '@agentic-ui/adapter-react';
import { bridgePaths, type PairedClient } from './config.js';
import { FrameResolver } from './frames.js';
import { relativizeAnnotation } from './paths.js';
import { FileStore, isAnnotation, MAX_BATCH } from './store.js';

export const VERSION = '0.0.0';
/**
 * What the daemon's HTTP API can do. Bump it when adding endpoints, so a newer MCP
 * server replaces an older daemon still running for the project (see DaemonClient).
 * 2: the session feed (/feed, /sessions, /messages, /permissions/:id).
 * 3: sessions that exit hand their notes and messages to the next one.
 * 4: follow-ups on notes (/annotations/:id/followups) and their thread.
 * 5: a recorded flow's video (POST /flows/:id/video).
 * 6: sessions say which agent they are (POST /sessions/:id { agent }), and agents that can't
 *    take pushed events collect theirs with POST /sessions/:id/inbox.
 * 7: a flow's replay (POST /flows/:id/replay): flow.json with the page's rrweb events.
 * 8: ticket drafts (/drafts): Improve asks a connected agent session to draft a note's ticket.
 */
export const BRIDGE_API = 8;
/** How long the extension's GET /drafts/:id may wait for the draft in one call. */
const DRAFT_WAIT_MAX_S = 30;
/** A draft request nobody answered is dropped after this long. */
const DRAFT_TTL_MS = 15 * 60_000;
const DRAFT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_BODY = 5 * 1024 * 1024;
/** A recorded flow's video: 5 minutes at 1080p is well under this. */
const MAX_VIDEO = 300 * 1024 * 1024;
const VIDEO_TYPES: Record<string, string> = { 'video/webm': 'webm', 'video/mp4': 'mp4' };
/** A flow's replay: DOM events for 5 minutes of a busy page. */
const MAX_REPLAY = 200 * 1024 * 1024;
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const SETTABLE: AnnotationStatus[] = ['acknowledged', 'resolved', 'dismissed'];
const EVENT_LOG_SIZE = 500;
const EXTENSION_ORIGIN = /^chrome-extension:\/\/([a-p]{32})$/;
const PAIR_CODE_TTL_MS = 5 * 60_000;
const PAIR_MAX_ATTEMPTS = 5;
const STREAM_TOKEN_TTL_MS = 2 * 60_000;
const ASK_ID = /^[A-Za-z0-9_-]{1,64}$/;
const FEED_SIZE = 300;
/** A session that hasn't called in for this long (its channel polls every 50 seconds) is gone. */
export const SESSION_IDLE_MS = 75_000;
/** A channel poll that hangs up without another following within this long: the session ended. */
const SESSION_GONE_MS = 5_000;
const SESSION_FORGET_MS = 60 * 60_000;
const SCREENSHOT = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/;

export interface DaemonOptions {
  root: string;
  /** 0 picks a free port (tests). */
  port: number;
  token: string;
  /** Exact origins allowed; default any localhost origin. */
  origins?: string[];
  /** Paired Chrome extensions, from local.json. */
  paired?: PairedClient[];
  /** Persists the paired list after a new pairing. */
  savePaired?: (paired: PairedClient[]) => void;
  /** How long after its channel poll hangs up a session counts as ended. Default 5 seconds (tests pass less). */
  sessionGoneMs?: number;
}

export interface Daemon {
  readonly port: number;
  readonly url: string;
  readonly store: FileStore;
  close(): Promise<void>;
}

interface OpenAsk extends PendingAsk {
  annotation: string;
  session: string;
  /** The question's tool call stopped waiting; the answer goes to the session's inbox. */
  detached: boolean;
}

/** "mcp__plugin_agentic-ui_agentic-ui__resolve" reads as "resolve (agentic-ui)"; built-in tools keep their names. */
export function toolLabel(tool: string): string {
  const m = /^mcp__(.+?)__(.+)$/.exec(tool);
  return m ? `${m[2]} (${m[1]!.replace(/^plugin_[^_]+_/, '')})` : tool;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function tokensMatch(given: string | null | undefined, expected: string): boolean {
  if (!given) return false;
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new HttpError(413, 'request body too large');
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
  } catch {
    throw new HttpError(400, 'invalid JSON');
  }
}

/** Streams a request body to a file, at most `max` bytes. A partial file is removed. */
async function saveBody(req: IncomingMessage, file: string, max: number): Promise<void> {
  const tmp = `${file}.part`;
  const out = createWriteStream(tmp);
  let size = 0;
  try {
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > max) throw new HttpError(413, 'file too large');
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
    }
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
    if (size === 0) throw new HttpError(400, 'empty file');
    renameSync(tmp, file);
  } catch (err) {
    out.destroy();
    rmSync(tmp, { force: true });
    throw err;
  }
}

/** Something for one Claude Code session's MCP server: the developer's answer or message, or a permission verdict. */
export type SessionEvent =
  | { type: 'answer'; annotation: string; question: string; answer: string }
  | { type: 'verdict'; request_id: string; behavior: 'allow' | 'deny' }
  | { type: 'message'; text: string; entry?: string; /** A follow-up on this note. */ annotation?: string; comment?: string }
  /** Improve asks the session to draft a note's ticket: it reads the request with get_ticket_request. */
  | { type: 'draft'; id: string; comment: string; page: string };

/** What Improve sends for an agent to draft: the prompts it would give a model, and the note's screenshot. */
export interface DraftRequest { system: string; user: string; schema?: unknown; image?: string; comment: string; page: string }

/** A draft request while it waits for, and after, the agent's answer. */
interface OpenDraft {
  id: string;
  request: DraftRequest;
  session: string;
  agent?: string;
  created: number;
  state: 'open' | 'taken' | 'done' | 'failed';
  text?: string;
  error?: string;
  waiters: Set<() => void>;
}

/** A feed entry before it gets its id and time. */
type NewEntry = SessionFeedEntry extends infer E ? (E extends unknown ? Omit<E, 'id' | 'at'> : never) : never;

export interface WatchResult { annotations: Annotation[]; cursor: number; inbox?: SessionEvent[] }

/** Status changes, kept briefly so a reconnecting browser can replay what it missed (Last-Event-ID). */
class EventHub {
  // Start from the clock so ids keep growing across daemon restarts; a browser
  // reconnecting with an old Last-Event-ID still receives every new event.
  private seq = Date.now();
  private readonly log: Array<{ id: number; event: 'status' | 'feed'; data: unknown }> = [];
  private readonly clients = new Set<ServerResponse>();
  private readonly waiters = new Set<() => void>();
  // Recent arrivals, so a watcher that passes the cursor it got last time misses nothing sent in between.
  private readonly arrivals: Array<{ seq: number; annotation: Annotation }> = [];
  // Per-session events, held until that session's MCP server collects them with /watch.
  private readonly inboxes = new Map<string, SessionEvent[]>();

  publish(update: StatusUpdate): void { this.emit('status', update); }

  /** The session feed changed (the side panel's Claude Code tab). */
  feed(data: SessionFeedEvent): void { this.emit('feed', data); }

  private emit(type: 'status' | 'feed', data: unknown): void {
    const event = { id: ++this.seq, event: type, data };
    this.log.push(event);
    if (this.log.length > EVENT_LOG_SIZE) this.log.shift();
    for (const res of this.clients) this.write(res, event);
  }

  arrived(added: Annotation[]): void {
    for (const annotation of added) this.arrivals.push({ seq: ++this.seq, annotation });
    if (this.arrivals.length > EVENT_LOG_SIZE) this.arrivals.splice(0, this.arrivals.length - EVENT_LOG_SIZE);
    for (const w of [...this.waiters]) w();
  }

  deliver(session: string, ...events: SessionEvent[]): void {
    if (events.length === 0) return;
    const box = this.inboxes.get(session) ?? [];
    box.push(...events);
    this.inboxes.set(session, box.slice(-EVENT_LOG_SIZE));
    for (const w of [...this.waiters]) w();
  }

  /** The latest sequence number: a cursor that skips everything so far. */
  get cursor(): number { return this.seq; }

  /** Takes a session's undelivered events away (it ended). */
  take(session: string): SessionEvent[] {
    const box = this.inboxes.get(session) ?? [];
    this.inboxes.delete(session);
    return box;
  }

  drain(session: string | undefined): SessionEvent[] {
    if (!session) return [];
    const box = this.inboxes.get(session) ?? [];
    this.inboxes.delete(session);
    return box;
  }

  subscribe(res: ServerResponse, lastEventId: number | undefined): void {
    res.write('retry: 2000\n\n');
    if (lastEventId !== undefined) for (const e of this.log) if (e.id > lastEventId) this.write(res, e);
    this.clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    res.on('close', () => { clearInterval(ping); this.clients.delete(res); });
  }

  /**
   * Annotations that arrived after `after`, waiting up to `ms` for some. Without
   * `after`, only ones that arrive during the wait. `cursor` goes in the next call.
   * With a session, also returns (and removes) that session's inbox.
   */
  wait(ms: number, after: number | undefined, session: string | undefined, onClose: (cancel: () => void) => void, wake?: string): Promise<WatchResult> {
    const since = after ?? this.seq;
    const newer = () => this.arrivals.filter((e) => e.seq > since).map((e) => e.annotation);
    const result = (): WatchResult => ({ annotations: newer(), cursor: this.seq, ...(session ? { inbox: this.drain(session) } : {}) });
    // `wake`: a session that collects its inbox itself (pull agents) stops waiting when something arrives for it.
    if (newer().length > 0 || (session && this.inboxes.has(session)) || (wake && this.inboxes.has(wake))) return Promise.resolve(result());
    return new Promise((resolve) => {
      const done = () => { clearTimeout(timer); this.waiters.delete(done); resolve(result()); };
      const timer = setTimeout(done, ms);
      this.waiters.add(done);
      onClose(done);
    });
  }

  closeAll(): void {
    for (const res of this.clients) res.end();
    for (const w of [...this.waiters]) w();
  }

  private write(res: ServerResponse, e: { id: number; event: string; data: unknown }): void {
    res.write(`id: ${e.id}\nevent: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`);
  }
}

/**
 * The bridge daemon: a localhost HTTP API for the toolbar (send, sync, live
 * status over SSE, Server Component frames) and for the MCP server that Claude
 * agents talk to through their drivers (list, get, watch, set status).
 */
export async function startDaemon(opts: DaemonOptions): Promise<Daemon> {
  const root = path.resolve(opts.root);
  const paths = bridgePaths(root);
  const store = new FileStore(paths.annotations);
  const frames = new FrameResolver(root);
  const hub = new EventHub();
  let port = opts.port;
  let paired = [...(opts.paired ?? [])];
  let pairing: { code: string; expires: number; attempts: number } | null = null;
  const streamTokens = new Map<string, number>(); // token -> expiry
  const claims = new Map<string, string>(); // annotation id -> the MCP session working on it
  const handledBy = new Map<string, string>(); // annotation id -> the session that last worked on it (follow-ups go there)
  const lastClaim = new Map<string, string>(); // session -> the annotation it acknowledged last
  // What Claude is waiting on, per annotation. In memory only: a restart ends every wait anyway.
  const asks = new Map<string, OpenAsk>();
  const askWaiters = new Map<string, Set<(answer: AskAnswer | null) => void>>(); // ask id -> waiting ask_developer calls
  const uncollected = new Map<string, string>(); // ask id -> an answer that came between two polls
  // Ticket drafts Improve asked agents for. In memory: a restart drops them, and the extension says so.
  const drafts = new Map<string, OpenDraft>();
  const settleDraft = (d: OpenDraft, patch: Partial<Pick<OpenDraft, 'state' | 'text' | 'error'>>) => {
    Object.assign(d, patch);
    for (const w of [...d.waiters]) w();
  };
  /** Gives a draft request to a connected session; false when none is connected. */
  const assignDraft = (d: OpenDraft, except?: string): boolean => {
    const target = sessionList().find((x) => x.connected && x.id !== except);
    if (!target) return false;
    d.session = target.id;
    d.agent = target.agent;
    d.state = 'open';
    hub.deliver(target.id, { type: 'draft', id: d.id, comment: d.request.comment, page: d.request.page });
    return true;
  };

  // ---- The session feed: what passed between the developer and Claude Code, for the side panel ----
  const feed: SessionFeedEntry[] = [];
  const sessions = new Map<string, SessionInfo>();
  const feedOf = new Map<string, string>(); // ask id or permission request id -> its feed entry id
  const openPermissions = new Map<string, { session: string; note?: string }>(); // request id -> where it came from
  const stamp = () => new Date().toISOString();
  const threadMessage = (from: ThreadMessage['from'], text: string): ThreadMessage => ({ id: randomBytes(9).toString('base64url'), from, text, at: stamp() });
  const putEntry = (e: SessionFeedEntry): SessionFeedEntry => {
    const i = feed.findIndex((x) => x.id === e.id);
    if (i >= 0) feed[i] = e;
    else { feed.push(e); if (feed.length > FEED_SIZE) feed.shift(); }
    hub.feed({ entry: e });
    return e;
  };
  const addEntry = (e: NewEntry): SessionFeedEntry => putEntry({ id: randomBytes(9).toString('base64url'), at: stamp(), ...e } as SessionFeedEntry);
  const patchEntry = (id: string, patch: Partial<SessionFeedEntry>) => {
    const e = feed.find((x) => x.id === id);
    if (e) putEntry({ ...e, ...patch } as SessionFeedEntry);
  };
  const amendEntry = (key: string, patch: Partial<SessionFeedEntry>) => {
    const id = feedOf.get(key);
    feedOf.delete(key);
    const e = id ? feed.find((x) => x.id === id) : undefined;
    if (e) putEntry({ ...e, ...patch } as SessionFeedEntry);
  };
  const sessionList = (): SessionInfo[] => [...sessions.values()].sort((a, b) => b.lastSeen.localeCompare(a.lastSeen));
  /** A session called in: it's connected. */
  const touch = (session: string, client?: string, agent?: string) => {
    const known = sessions.get(session);
    client ??= known?.client;
    agent ??= known?.agent;
    const info: SessionInfo = { id: session, startedAt: known?.startedAt ?? stamp(), lastSeen: stamp(), connected: true, ...(client ? { client } : {}), ...(agent ? { agent } : {}) };
    sessions.set(session, info);
    if (!known?.connected || client !== known.client || agent !== known.agent) {
      if (!known?.connected) addEntry({ kind: 'session', session, state: 'connected', ...(info.client ? { client: info.client } : {}) });
      hub.feed({ sessions: sessionList() });
      handOver(session);
    }
  };
  // Developer messages no live session has collected yet; the next session to connect gets them.
  const unsent: Array<Extract<SessionEvent, { type: 'message' }>> = [];
  // Messages sent to a session in a poll answer, until its next poll confirms it got that answer.
  const inFlight = new Map<string, { cursor: number; messages: Array<Extract<SessionEvent, { type: 'message' }>> }>();
  /** Hands waiting messages to a session and records which session they went to. */
  const handOver = (session: string) => {
    if (!unsent.length) return;
    const list = unsent.splice(0);
    hub.deliver(session, ...list);
    for (const m of list) if (m.entry) patchEntry(m.entry, { session });
  };
  const disconnect = (session: string) => {
    const s = sessions.get(session);
    if (!s?.connected) return;
    sessions.set(session, { ...s, connected: false });
    for (const [rid, p] of openPermissions) if (p.session === session) finishPermission(rid, 'elsewhere');
    addEntry({ kind: 'session', session, state: 'disconnected' });
    // Messages it never collected go to another session (answers and verdicts were for it alone).
    // That includes ones in a poll answer it never confirmed: it may have died as the answer went out.
    unsent.push(...(inFlight.get(session)?.messages ?? []));
    inFlight.delete(session);
    unsent.push(...hub.take(session).filter((e): e is Extract<SessionEvent, { type: 'message' }> => e.type === 'message'));
    // Notes it was working on go back to pending, for the next session to pick up.
    const released: Annotation[] = [];
    for (const [id, owner] of [...claims]) {
      if (owner !== session) continue;
      claims.delete(id);
      const a = store.get(id);
      if (a?.status !== 'acknowledged') continue;
      closeAsk(id);
      released.push(store.setStatus(id, 'pending', a.reply)!);
      hub.publish({ id, status: 'pending', ...(a.reply !== undefined ? { reply: a.reply } : {}), ask: null });
    }
    lastClaim.delete(session);
    if (released.length) hub.arrived(released);
    // Drafts it hadn't answered go to another session, or fail so the tester isn't left waiting.
    for (const d of drafts.values()) {
      if (d.session !== session || (d.state !== 'open' && d.state !== 'taken')) continue;
      if (!assignDraft(d, session)) settleDraft(d, { state: 'failed', error: 'The agent session ended before it drafted the ticket.' });
    }
    const next = sessionList().find((x) => x.connected);
    if (next) handOver(next.id);
    hub.feed({ sessions: sessionList() });
  };
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const s of [...sessions.values()]) {
      const idle = now - Date.parse(s.lastSeen);
      if (s.connected && idle > SESSION_IDLE_MS) disconnect(s.id);
      else if (!s.connected && idle > SESSION_FORGET_MS) { sessions.delete(s.id); hub.feed({ sessions: sessionList() }); }
    }
    for (const d of [...drafts.values()]) if (now - d.created > DRAFT_TTL_MS) { settleDraft(d, { state: 'failed', error: 'The agent didn\'t answer in time.' }); drafts.delete(d.id); }
  }, 15_000);
  sweep.unref();
  const finishPermission = (requestId: string, outcome: 'allow' | 'deny' | 'elsewhere'): { session: string; note?: string } | undefined => {
    const p = openPermissions.get(requestId);
    if (!p) return undefined;
    openPermissions.delete(requestId);
    amendEntry(requestId, { open: false, outcome } as Partial<SessionFeedEntry>);
    return p;
  };
  /** The developer allowed or denied a tool, from the pin or the side panel. False when it's no longer open. */
  const decidePermission = (requestId: string, behavior: 'allow' | 'deny'): boolean => {
    const p = finishPermission(requestId, behavior);
    if (!p) return false;
    hub.deliver(p.session, { type: 'verdict', request_id: requestId, behavior });
    if (p.note && asks.get(p.note)?.id === requestId) { closeAsk(p.note, { askId: requestId, behavior }); publishAsk(p.note); }
    return true;
  };

  const publicAsk = (a: OpenAsk): PendingAsk => ({
    id: a.id, kind: a.kind, text: a.text, ...(a.detail ? { detail: a.detail } : {}), ...(a.options?.length ? { options: a.options } : {}),
  });
  const publishAsk = (annotation: string) => {
    const a = store.get(annotation);
    if (!a) return;
    const open = asks.get(annotation);
    hub.publish({ id: annotation, status: a.status, ...(a.reply !== undefined ? { reply: a.reply } : {}), ask: open ? publicAsk(open) : null });
  };
  const closeAsk = (annotation: string, answer: AskAnswer | null = null) => {
    const open = asks.get(annotation);
    if (!open) return;
    asks.delete(annotation);
    const waiters = askWaiters.get(open.id);
    askWaiters.delete(open.id);
    waiters?.forEach((w) => w(answer));
    if (open.kind === 'question') amendEntry(open.id, { open: false, ...(answer?.text !== undefined ? { answer: answer.text } : {}) } as Partial<SessionFeedEntry>);
  };
  /**
   * A session that calls in again has moved on: a permission prompt it had open was
   * answered in the terminal. Withdraw it from the pin.
   */
  const settlePermissions = (session: string) => {
    for (const [annotation, open] of asks) {
      if (open.session === session && open.kind === 'permission') { closeAsk(annotation); publishAsk(annotation); }
    }
    for (const [rid, p] of openPermissions) if (p.session === session) finishPermission(rid, 'elsewhere');
  };

  const extensionId = (origin: string | undefined) => (origin ? EXTENSION_ORIGIN.exec(origin)?.[1] : undefined);
  const localOrigin = (origin: string) => (opts.origins ? opts.origins.includes(origin) : LOCAL_ORIGIN.test(origin));
  // A paired extension's origin is allowed; any extension may try to complete pairing.
  const originAllowed = (origin: string, pathname?: string) => {
    const ext = extensionId(origin);
    if (ext) return pathname === '/pair/complete' || paired.some((p) => p.id === ext);
    return localOrigin(origin);
  };

  /** Main token from any allowed caller; a paired token only from its own extension; a stream token only for /events. */
  const authorized = (token: string | null | undefined, origin: string | undefined, pathname: string): boolean => {
    if (pathname === '/pair/complete') return true; // the code is the credential
    const ext = extensionId(origin);
    if (ext) {
      const client = paired.find((p) => p.id === ext);
      return !!client && tokensMatch(token, client.token);
    }
    if (tokensMatch(token, opts.token)) return true;
    // Chrome sends no Origin on an extension's GET requests. Web pages always send
    // one cross-origin, so a paired token without Origin comes from the extension.
    if (origin === undefined && paired.some((p) => tokensMatch(token, p.token))) return true;
    if (pathname === '/events' && token) {
      const expires = streamTokens.get(token);
      if (expires !== undefined && expires > Date.now()) return true;
    }
    return false;
  };

  /**
   * Saves a note's screenshots as files and keeps only their paths, so annotations.json and MCP
   * stay small: the first as `screenshot`, any taken later (New screenshot) as `more`.
   */
  const extractScreenshot = (a: Annotation): Annotation => {
    if (!a.screenshot && !a.moreScreenshots) return a;
    const { screenshot, moreScreenshots, ...rest } = a;
    const save = (s: { dataUrl: string; rect: unknown }, n: number) => {
      const m = SCREENSHOT.exec(s.dataUrl);
      if (!m) return null;
      const ext = m[1] === 'jpeg' ? 'jpg' : m[1]!;
      const name = `${a.id.replace(/[^A-Za-z0-9_-]/g, '_')}${n ? `-${n + 1}` : ''}.${ext}`;
      mkdirSync(paths.screenshots, { recursive: true });
      writeFileSync(path.join(paths.screenshots, name), Buffer.from(m[2]!, 'base64'));
      return { file: path.relative(root, path.join(paths.screenshots, name)).split(path.sep).join('/'), rect: s.rect };
    };
    const first = screenshot ? save(screenshot, 0) : null;
    const more = (moreScreenshots ?? []).map((s, i) => save(s, i + 1)).filter((x) => !!x);
    if (!first && !more.length) return rest as Annotation;
    return { ...rest, extensions: { ...rest.extensions, bridge: { ...(first ? { screenshot: first } : {}), ...(more.length ? { more } : {}) } } } as Annotation;
  };
  const hostAllowed = (host: string | undefined) =>
    !!host && [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(host.toLowerCase());

  const send = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };

  const setStatus = (id: string, status: AnnotationStatus, reply?: string, session?: string): Annotation => {
    if (!SETTABLE.includes(status)) throw new HttpError(400, `status must be one of ${SETTABLE.join(', ')}`);
    const current = store.get(id);
    if (!current) throw new HttpError(404, `no annotation with id ${id}`);
    // Several Claude Code sessions can hear about the same annotation; the first to acknowledge it owns it.
    if (status === 'acknowledged' && session) {
      if (current.status === 'resolved' || current.status === 'dismissed') {
        throw new HttpError(409, `this annotation is already ${current.status}${current.reply ? `: ${current.reply}` : ''}`);
      }
      const owner = claims.get(id);
      if (owner !== undefined && owner !== session) throw new HttpError(409, 'another Claude Code session is already working on this annotation');
      claims.set(id, session);
      lastClaim.set(session, id);
    } else if (status !== 'acknowledged') {
      claims.delete(id);
    }
    if (session) { touch(session); settlePermissions(session); }
    const closing = status !== 'acknowledged' && asks.has(id);
    if (closing) closeAsk(id);
    if (session) handledBy.set(id, session);
    let a = store.setStatus(id, status, reply)!;
    // Claude's replies join the note's conversation, after the developer's follow-ups.
    if (reply !== undefined) a = store.update(id, (x) => ({ ...x, thread: [...(x.thread ?? []), threadMessage('agent', reply)] }))!;
    addEntry({ kind: 'status', ...(session ? { session } : {}), note: id, comment: a.comment, status, ...(reply !== undefined ? { reply } : {}) });
    const open = asks.get(id);
    hub.publish({ id, status, ...(reply !== undefined ? { reply, thread: a.thread } : {}), ...(open ? { ask: publicAsk(open) } : closing ? { ask: null } : {}) });
    return a;
  };

  async function route(req: IncomingMessage, res: ServerResponse, url: URL, cors: Record<string, string>): Promise<void> {
    const method = req.method ?? 'GET';
    const p = url.pathname;
    const ok = (body: unknown) => send(res, 200, body, cors);

    if (method === 'GET' && p === '/health') return ok({ ok: true, project: path.basename(root), version: VERSION, api: BRIDGE_API });

    if (method === 'POST' && p === '/annotations') {
      const body = (await readJson(req)) as { annotations?: unknown };
      const list = body?.annotations;
      if (!Array.isArray(list) || list.length > MAX_BATCH || !list.every(isAnnotation)) {
        throw new HttpError(400, `expected { annotations: Annotation[] } with at most ${MAX_BATCH} schema v1 annotations`);
      }
      const added = store.add(list, (a) => extractScreenshot(relativizeAnnotation(a, root)));
      hub.arrived(added);
      if (added.length) addEntry({ kind: 'notes', notes: added.map((a) => ({ id: a.id, comment: a.comment })) });
      return ok({ ok: true, accepted: added.length });
    }

    // A recorded flow's video, before its annotation: saved in the project for Claude to look at.
    const video = method === 'POST' ? /^\/flows\/([A-Za-z0-9_-]{1,100})\/video$/.exec(p) : null;
    if (video) {
      const ext = VIDEO_TYPES[String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase()];
      if (!ext) throw new HttpError(415, 'expected a video/webm or video/mp4 body');
      mkdirSync(paths.flows, { recursive: true });
      const target = path.join(paths.flows, `flow-${video[1]}.${ext}`);
      await saveBody(req, target, MAX_VIDEO);
      return ok({ ok: true, file: path.relative(root, target).split(path.sep).join('/') });
    }

    // A flow's replay (Video + replay): flow.json with the page's DOM events, read with inspect_flow.
    const replay = method === 'POST' ? /^\/flows\/([A-Za-z0-9_-]{1,100})\/replay$/.exec(p) : null;
    if (replay) {
      if (String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase() !== 'application/json') throw new HttpError(415, 'expected an application/json body');
      mkdirSync(paths.flows, { recursive: true });
      const target = path.join(paths.flows, `flow-${replay[1]}.json`);
      await saveBody(req, target, MAX_REPLAY);
      return ok({ ok: true, file: path.relative(root, target).split(path.sep).join('/') });
    }

    if (method === 'GET' && p === '/annotations') {
      const ids = url.searchParams.get('ids');
      if (ids !== null) {
        const updates = ids.split(',').filter(Boolean).map((id) => store.get(id)).filter((a): a is Annotation => !!a)
          .map((a): StatusUpdate => {
            const open = asks.get(a.id);
            return { id: a.id, status: a.status, ...(a.reply !== undefined ? { reply: a.reply } : {}), ask: open ? publicAsk(open) : null, ...(a.thread ? { thread: a.thread } : {}) };
          });
        return ok({ updates });
      }
      const status = url.searchParams.get('status');
      return ok({ annotations: store.list(status ? (status.split(',') as AnnotationStatus[]) : undefined) });
    }

    const one = p.match(/^\/annotations\/([^/]+)(\/status)?$/);
    if (one) {
      const id = decodeURIComponent(one[1]!);
      if (method === 'GET' && !one[2]) {
        const a = store.get(id);
        if (!a) throw new HttpError(404, `no annotation with id ${id}`);
        return ok({ annotation: a });
      }
      if (method === 'POST' && one[2]) {
        const body = (await readJson(req)) as { status?: AnnotationStatus; reply?: unknown; session?: unknown };
        const reply = typeof body?.reply === 'string' ? body.reply.slice(0, 4000) : undefined;
        const session = typeof body?.session === 'string' && body.session ? body.session.slice(0, 100) : undefined;
        return ok({ annotation: setStatus(id, body?.status as AnnotationStatus, reply, session) });
      }
    }

    // The developer adds a follow-up to a sent note. A resolved or dismissed note opens again,
    // and the session that worked on it (else any live one, else the next to start) gets it.
    const followOn = p.match(/^\/annotations\/([^/]+)\/followups$/);
    if (method === 'POST' && followOn) {
      const id = decodeURIComponent(followOn[1]!);
      const body = (await readJson(req)) as { text?: unknown };
      const text = typeof body?.text === 'string' ? body.text.trim().slice(0, 8000) : '';
      if (!text) throw new HttpError(400, 'expected { text }');
      const current = store.get(id);
      if (!current) throw new HttpError(404, `no annotation with id ${id}`);
      const reopen = current.status === 'resolved' || current.status === 'dismissed';
      const a = store.update(id, (x) => ({ ...x, ...(reopen ? { status: 'pending' as const } : {}), thread: [...(x.thread ?? []), threadMessage('developer', text)] }))!;
      const open = asks.get(id);
      const update: StatusUpdate = { id, status: a.status, ...(a.reply !== undefined ? { reply: a.reply } : {}), ask: open ? publicAsk(open) : null, thread: a.thread };
      hub.publish(update);
      const live = sessionList().filter((x) => x.connected);
      const target = live.find((x) => x.id === claims.get(id)) ?? live.find((x) => x.id === handledBy.get(id)) ?? live[0];
      const entry = addEntry({ kind: 'message', ...(target ? { session: target.id } : {}), from: 'developer', text, note: id, comment: a.comment, delivered: false });
      const event = { type: 'message' as const, text, entry: entry.id, annotation: id, comment: a.comment };
      if (target) hub.deliver(target.id, event); else unsent.push(event);
      return ok({ update });
    }

    // Claude asks the developer about a note (the MCP ask_developer tool). Shown on the pin.
    const askOn = p.match(/^\/annotations\/([^/]+)\/ask$/);
    if (method === 'POST' && askOn) {
      const id = decodeURIComponent(askOn[1]!);
      const body = (await readJson(req)) as { session?: unknown; question?: unknown; options?: unknown };
      const session = typeof body?.session === 'string' && body.session ? body.session.slice(0, 100) : '';
      const question = typeof body?.question === 'string' ? body.question.trim().slice(0, 4000) : '';
      if (!session || !question) throw new HttpError(400, 'expected { session, question, options? }');
      const options = Array.isArray(body.options)
        ? body.options.filter((o): o is string => typeof o === 'string' && o.trim() !== '').slice(0, 6).map((o) => o.trim().slice(0, 200))
        : [];
      const a = store.get(id);
      if (!a) throw new HttpError(404, `no annotation with id ${id}`);
      if (a.status === 'resolved' || a.status === 'dismissed') throw new HttpError(409, `this annotation is already ${a.status}`);
      const owner = claims.get(id);
      if (owner !== undefined && owner !== session) throw new HttpError(409, 'another Claude Code session is working on this annotation');
      touch(session);
      settlePermissions(session);
      closeAsk(id);
      claims.set(id, session);
      lastClaim.set(session, id);
      if (a.status === 'pending') store.setStatus(id, 'acknowledged');
      const open: OpenAsk = { id: randomBytes(9).toString('base64url'), kind: 'question', text: question, options, annotation: id, session, detached: false };
      asks.set(id, open);
      feedOf.set(open.id, addEntry({ kind: 'question', session, askId: open.id, note: id, comment: a.comment, text: question, ...(options.length ? { options } : {}), open: true }).id);
      publishAsk(id);
      return ok({ ask: publicAsk(open) });
    }

    // The ask_developer call waits here for the answer.
    const askWait = p.match(/^\/asks\/([^/]+)(\/detach)?$/);
    if (askWait) {
      const askId = decodeURIComponent(askWait[1]!);
      const open = [...asks.values()].find((a) => a.id === askId);
      const early = uncollected.get(askId);
      if (early !== undefined && (method === 'GET' || method === 'POST')) {
        uncollected.delete(askId);
        return ok({ answer: { askId, text: early }, open: false });
      }
      if (method === 'POST' && askWait[2]) {
        // The tool call stopped waiting: a later answer goes to the session's inbox instead.
        if (open) open.detached = true;
        return ok({ answer: null, open: !!open });
      }
      if (method === 'GET' && !askWait[2]) {
        if (!open) return ok({ answer: null, open: false });
        const seconds = Math.min(Math.max(Number(url.searchParams.get('timeout') ?? 30) || 30, 1), 60);
        const answer = await new Promise<AskAnswer | null>((resolve) => {
          const set = askWaiters.get(askId) ?? new Set();
          const done = (v: AskAnswer | null) => { clearTimeout(timer); set.delete(done); resolve(v); };
          const timer = setTimeout(() => done(null), seconds * 1000);
          set.add(done);
          askWaiters.set(askId, set);
          req.on('close', () => done(null));
        });
        if (res.destroyed) {
          // The answer arrived as the caller hung up: don't lose it.
          if (answer?.text !== undefined) hub.deliver(open.session, { type: 'answer', annotation: open.annotation, question: open.text, answer: answer.text });
          return;
        }
        return ok({ answer, open: asks.get(open.annotation)?.id === askId });
      }
    }

    // Claude Code wants to use a tool (relayed by the MCP server). Shown on the note the session is working on.
    if (method === 'POST' && p === '/permissions') {
      const body = (await readJson(req)) as Record<string, unknown>;
      const str = (k: string, max: number) => (typeof body?.[k] === 'string' ? (body[k] as string).slice(0, max) : '');
      const session = str('session', 100), requestId = str('request_id', 64), tool = str('tool_name', 200);
      if (!session || !ASK_ID.test(requestId) || !tool) throw new HttpError(400, 'expected { session, request_id, tool_name, description, input_preview }');
      touch(session);
      settlePermissions(session);
      const description = str('description', 4000), detail = str('input_preview', 4000);
      const text = `Claude wants to use ${toolLabel(tool)}${description ? `: ${description}` : ''}`;
      // Every prompt goes to the side panel; one made while working on a note also goes on its pin.
      const id = lastClaim.get(session);
      const note = id ? store.get(id) : undefined;
      const onPin = !!id && !!note && note.status === 'acknowledged' && claims.get(id) === session && asks.get(id)?.kind !== 'question';
      openPermissions.set(requestId, { session, ...(onPin ? { note: id } : {}) });
      feedOf.set(requestId, addEntry({ kind: 'permission', session, requestId, ...(onPin ? { note: id } : {}), tool: toolLabel(tool), text, ...(detail ? { detail } : {}), open: true }).id);
      if (!onPin) return ok({ annotation: null });
      asks.set(id!, { id: requestId, kind: 'permission', annotation: id!, session, detached: true, text, detail });
      publishAsk(id!);
      return ok({ annotation: id });
    }

    // The developer allows or denies a tool from the side panel.
    const verdictOn = p.match(/^\/permissions\/([^/]+)$/);
    if (method === 'POST' && verdictOn) {
      const body = (await readJson(req)) as { behavior?: unknown };
      if (body?.behavior !== 'allow' && body?.behavior !== 'deny') throw new HttpError(400, 'expected behavior "allow" or "deny"');
      if (!decidePermission(decodeURIComponent(verdictOn[1]!), body.behavior)) throw new HttpError(410, 'Claude is no longer waiting for this answer');
      return ok({ ok: true });
    }

    // The side panel's Claude Code tab.
    if (method === 'GET' && p === '/feed') return ok({ project: path.basename(root), sessions: sessionList(), entries: feed });

    // A Claude Code session's MCP server starts or stops.
    const sessionOn = p.match(/^\/sessions\/([^/]+)(?:\/(close|messages|inbox))?$/);
    if (method === 'POST' && sessionOn) {
      const session = decodeURIComponent(sessionOn[1]!).slice(0, 100);
      const body = (await readJson(req)) as { client?: unknown; agent?: unknown; text?: unknown } | null;
      if (sessionOn[2] === 'close') { disconnect(session); return ok({ ok: true }); }
      if (sessionOn[2] === 'inbox') {
        // A session without a channel takes its events with a tool call; they reach the agent in its result.
        touch(session);
        const inbox = hub.drain(session);
        for (const m of inbox) if (m.type === 'message' && m.entry) patchEntry(m.entry, { delivered: true } as Partial<SessionFeedEntry>);
        return ok({ inbox });
      }
      if (sessionOn[2] === 'messages') {
        // Claude writes to the developer (the MCP reply tool).
        const text = typeof body?.text === 'string' ? body.text.trim().slice(0, 8000) : '';
        if (!text) throw new HttpError(400, 'expected { text }');
        touch(session);
        return ok({ entry: addEntry({ kind: 'message', session, from: 'claude', text }) });
      }
      const str = (v: unknown) => (typeof v === 'string' && v ? v.slice(0, 100) : undefined);
      touch(session, str(body?.client), str(body?.agent));
      return ok({ ok: true });
    }

    // ---- Ticket drafts: Improve asks an agent session to draft a note's ticket ----
    if (method === 'POST' && p === '/drafts') {
      const body = (await readJson(req)) as Partial<DraftRequest> | null;
      const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
      const request: DraftRequest = {
        system: str(body?.system, 40_000), user: str(body?.user, 200_000), comment: str(body?.comment, 2000), page: str(body?.page, 2000),
        ...(body?.schema && typeof body.schema === 'object' ? { schema: body.schema } : {}),
        ...(typeof body?.image === 'string' && SCREENSHOT.test(body.image) ? { image: body.image } : {}),
      };
      if (!request.system || !request.user) throw new HttpError(400, 'expected { system, user, comment, page, schema?, image? }');
      const d: OpenDraft = { id: randomBytes(9).toString('base64url'), request, session: '', created: Date.now(), state: 'open', waiters: new Set() };
      if (!assignDraft(d)) throw new HttpError(409, 'no agent session is connected to this bridge');
      drafts.set(d.id, d);
      return ok({ id: d.id, ...(d.agent ? { agent: d.agent } : {}) });
    }
    const draftOn = p.match(/^\/drafts\/([^/]+)(\/request|\/result)?$/);
    if (draftOn) {
      const id = decodeURIComponent(draftOn[1]!);
      const d = DRAFT_ID.test(id) ? drafts.get(id) : undefined;
      if (!d) throw new HttpError(404, 'no such draft request; it may have expired or the bridge restarted');
      const view = () => ({ state: d.state, ...(d.text !== undefined ? { text: d.text } : {}), ...(d.error ? { error: d.error } : {}), ...(d.agent ? { agent: d.agent } : {}) });
      if (method === 'GET' && !draftOn[2]) {
        // The extension waits for the draft.
        const wait = Math.min(DRAFT_WAIT_MAX_S, Math.max(0, Number(url.searchParams.get('timeout') ?? 0) || 0));
        if (wait > 0 && (d.state === 'open' || d.state === 'taken')) {
          await new Promise<void>((resolve) => {
            const done = () => { clearTimeout(timer); d.waiters.delete(done); resolve(); };
            const timer = setTimeout(done, wait * 1000);
            d.waiters.add(done);
            req.on('close', done);
          });
        }
        return ok(view());
      }
      if (method === 'DELETE' && !draftOn[2]) {
        drafts.delete(id);
        settleDraft(d, { state: 'failed', error: 'Cancelled.' });
        return ok({ ok: true });
      }
      if (method === 'GET' && draftOn[2] === '/request') {
        // The agent reads what to draft (get_ticket_request).
        const session = url.searchParams.get('session') ?? undefined;
        if (session) touch(session);
        if (d.state === 'done' || d.state === 'failed') throw new HttpError(410, d.state === 'done' ? 'this ticket was already drafted' : `this request ended: ${d.error ?? 'cancelled'}`);
        if (d.state === 'open') { d.state = 'taken'; if (session) { d.session = session; d.agent = sessions.get(session)?.agent ?? d.agent; } }
        return ok({ request: d.request });
      }
      if (method === 'POST' && draftOn[2] === '/result') {
        // The agent hands the draft back (submit_ticket_draft).
        const body = (await readJson(req)) as { text?: unknown; error?: unknown; session?: unknown } | null;
        if (typeof body?.session === 'string') touch(body.session);
        if (d.state === 'done' || d.state === 'failed') throw new HttpError(410, d.state === 'done' ? 'this ticket was already drafted' : `this request ended: ${d.error ?? 'cancelled'}`);
        const text = typeof body?.text === 'string' ? body.text.trim().slice(0, 50_000) : '';
        const error = typeof body?.error === 'string' ? body.error.trim().slice(0, 2000) : '';
        if (!text && !error) throw new HttpError(400, 'expected { text } or { error }');
        settleDraft(d, text ? { state: 'done', text } : { state: 'failed', error });
        return ok({ ok: true });
      }
      throw new HttpError(405, 'method not allowed');
    }

    // The developer writes to Claude from the side panel; it reaches the session as a channel message.
    if (method === 'POST' && p === '/messages') {
      const body = (await readJson(req)) as { text?: unknown; session?: unknown };
      const text = typeof body?.text === 'string' ? body.text.trim().slice(0, 8000) : '';
      if (!text) throw new HttpError(400, 'expected { text, session? }');
      const live = sessionList().filter((s) => s.connected);
      const target = live.find((s) => s.id === body.session) ?? live[0];
      // With no session, the message waits for the next one to connect.
      const entry = addEntry({ kind: 'message', ...(target ? { session: target.id } : {}), from: 'developer', text, delivered: false });
      const event = { type: 'message' as const, text, entry: entry.id };
      if (target) hub.deliver(target.id, event); else unsent.push(event);
      return ok({ entry });
    }

    // The developer answers from the pin or the side panel.
    const answerOn = p.match(/^\/annotations\/([^/]+)\/answer$/);
    if (method === 'POST' && answerOn) {
      const id = decodeURIComponent(answerOn[1]!);
      const body = (await readJson(req)) as { askId?: unknown; text?: unknown; behavior?: unknown };
      const open = asks.get(id);
      if (!open || open.id !== body?.askId) throw new HttpError(410, 'Claude is no longer waiting for this answer');
      if (open.kind === 'permission') {
        if (body.behavior !== 'allow' && body.behavior !== 'deny') throw new HttpError(400, 'expected behavior "allow" or "deny"');
        const behavior = body.behavior;
        if (!decidePermission(open.id, behavior)) {
          closeAsk(id, { askId: open.id, behavior });
          hub.deliver(open.session, { type: 'verdict', request_id: open.id, behavior });
        }
      } else {
        const text = typeof body.text === 'string' ? body.text.trim().slice(0, 4000) : '';
        if (!text) throw new HttpError(400, 'expected { askId, text }');
        const waiting = (askWaiters.get(open.id)?.size ?? 0) > 0;
        closeAsk(id, { askId: open.id, text });
        if (!waiting && open.detached) hub.deliver(open.session, { type: 'answer', annotation: id, question: open.text, answer: text });
        else if (!waiting) {
          uncollected.set(open.id, text); // collected by the tool's next poll
          if (uncollected.size > 100) uncollected.delete(uncollected.keys().next().value!);
        }
      }
      publishAsk(id);
      return ok({ ok: true });
    }

    if (method === 'GET' && p === '/watch') {
      const seconds = Math.min(Math.max(Number(url.searchParams.get('timeout') ?? 30) || 30, 1), 60);
      const afterParam = url.searchParams.get('after');
      const after = afterParam !== null && /^\d+$/.test(afterParam) ? Number(afterParam) : undefined;
      const session = url.searchParams.get('session')?.slice(0, 100) || undefined;
      const wake = url.searchParams.get('wake')?.slice(0, 100) || undefined;
      if (session) touch(session);
      if (wake) touch(wake);
      // A poll with the cursor from the last answer means the session got that answer and its messages.
      const sent = session ? inFlight.get(session) : undefined;
      if (session && sent && after !== undefined && after >= sent.cursor) {
        inFlight.delete(session);
        for (const m of sent.messages) if (m.entry) patchEntry(m.entry, { delivered: true } as Partial<SessionFeedEntry>);
      }
      // A channel's first poll: notes still waiting for a session (sent while none was running) come right away.
      if (session && after === undefined) {
        // Also notes acknowledged by a session nobody owns any more (the daemon restarted since).
        const waiting = store.list(['pending', 'acknowledged']).filter((a) => a.status === 'pending' || !claims.has(a.id));
        if (waiting.length) return delivered(session, { annotations: waiting, cursor: hub.cursor, inbox: hub.drain(session) });
      }
      let closed = false;
      const result = await hub.wait(seconds * 1000, after, session, (cancel) => res.on('close', () => {
        if (res.writableFinished) return;
        closed = true;
        cancel();
        // The channel polls without pause, so a poll that hangs up and isn't followed by another means the session ended.
        if (session) {
          const at = Date.now();
          setTimeout(() => { const s = sessions.get(session); if (s?.connected && Date.parse(s.lastSeen) <= at) disconnect(session); }, opts.sessionGoneMs ?? SESSION_GONE_MS).unref();
        }
      }), wake);
      // Nobody to hand the session's events to: keep them for the next call.
      if (closed || res.destroyed) { if (session && result.inbox?.length) hub.deliver(session, ...result.inbox); return; }
      if (session && sessions.get(session)?.connected) touch(session);
      return delivered(session, result);
    }

    /** Answers a channel poll. Developer messages in it count as delivered once the next poll confirms. */
    function delivered(session: string | undefined, result: WatchResult): void {
      ok(result);
      const messages = (result.inbox ?? []).filter((e): e is Extract<SessionEvent, { type: 'message' }> => e.type === 'message');
      if (session && messages.length) inFlight.set(session, { cursor: result.cursor, messages: [...(inFlight.get(session)?.messages ?? []), ...messages] });
    }

    if (method === 'GET' && p === '/events') {
      res.writeHead(200, { ...cors, 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      const last = Number(req.headers['last-event-id'] ?? url.searchParams.get('lastEventId'));
      hub.subscribe(res, Number.isFinite(last) ? last : undefined);
      return;
    }

    if (method === 'POST' && p === '/pair/start') {
      // Only local processes (the CLI) start pairing: browsers always send an Origin.
      if (req.headers.origin !== undefined) throw new HttpError(403, 'pairing starts from the command line');
      pairing = { code: String(randomInt(0, 1_000_000)).padStart(6, '0'), expires: Date.now() + PAIR_CODE_TTL_MS, attempts: 0 };
      return ok({ code: `${port}-${pairing.code}`, expiresAt: new Date(pairing.expires).toISOString() });
    }

    if (method === 'POST' && p === '/pair/complete') {
      const ext = extensionId(req.headers.origin);
      if (!ext) throw new HttpError(403, 'pairing is for the Chrome extension');
      const body = (await readJson(req)) as { code?: unknown };
      const given = typeof body?.code === 'string' ? body.code.trim().replace(/^\d+-/, '') : '';
      if (!pairing || pairing.expires < Date.now()) { pairing = null; throw new HttpError(410, 'no pairing code is active; get a new one with /agentic-ui:pair in Claude Code (or `agentic-ui pair`)'); }
      if (!tokensMatch(given, pairing.code)) {
        pairing.attempts += 1;
        if (pairing.attempts >= PAIR_MAX_ATTEMPTS) pairing = null;
        throw new HttpError(401, 'wrong pairing code');
      }
      pairing = null;
      const client: PairedClient = { id: ext, token: randomBytes(24).toString('hex'), createdAt: new Date().toISOString() };
      paired = [...paired.filter((c) => c.id !== ext), client];
      opts.savePaired?.(paired);
      return ok({ token: client.token, project: path.basename(root) });
    }

    if (method === 'POST' && p === '/stream-token') {
      const now = Date.now();
      for (const [t, exp] of streamTokens) if (exp < now) streamTokens.delete(t);
      const token = randomBytes(18).toString('hex');
      streamTokens.set(token, now + STREAM_TOKEN_TTL_MS);
      return ok({ url: `http://127.0.0.1:${port}/events?token=${token}` });
    }

    if (method === 'POST' && p === '/resolve-frames') {
      const body = (await readJson(req)) as { frames?: unknown };
      const list = Array.isArray(body?.frames) ? (body.frames as StackFrame[]) : null;
      if (!list || !list.every((f) => f && typeof f.url === 'string' && Number.isInteger(f.line) && Number.isInteger(f.column))) {
        throw new HttpError(400, 'expected { frames: { url, line, column }[] }');
      }
      return ok({ locations: await frames.resolve(list) });
    }

    throw new HttpError(404, 'not found');
  }

  const server = createServer((req, res) => {
    const origin = req.headers.origin;
    const pathname = (req.url ?? '/').split('?')[0]!;
    // A valid stream token lets any page open /events: it is short-lived and only reads status.
    const streamToken = pathname === '/events' ? new URL(req.url ?? '/', 'http://x').searchParams.get('token') : null;
    const streamOk = !!streamToken && (streamTokens.get(streamToken) ?? 0) > Date.now();
    const allowed = (o: string) => originAllowed(o, pathname) || streamOk;
    // Only echo origins we accept, so refused pages can't even read the error.
    const cors: Record<string, string> = origin && allowed(origin)
      ? { 'access-control-allow-origin': origin, vary: 'Origin' }
      : {};
    void (async () => {
      // 1. Host: blocks DNS rebinding (a remote name that resolves to 127.0.0.1).
      if (!hostAllowed(req.headers.host)) throw new HttpError(403, 'host not allowed');
      // 2. Origin: browsers always send it cross-origin; only local dev pages may call.
      if (origin !== undefined && !allowed(origin)) throw new HttpError(403, 'origin not allowed');
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      if (req.method === 'OPTIONS') {
        res.writeHead(204, {
          ...cors,
          'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
          'access-control-allow-headers': 'content-type, x-agentic-ui-token, last-event-id',
          'access-control-max-age': '600',
          // Chrome's Private Network Access preflight.
          ...(req.headers['access-control-request-private-network'] ? { 'access-control-allow-private-network': 'true' } : {}),
        });
        res.end();
        return;
      }
      // 3. Token: EventSource can't set headers, so /events also accepts ?token=.
      const token = (req.headers['x-agentic-ui-token'] as string | undefined) ?? url.searchParams.get('token');
      if (!authorized(token, origin, url.pathname)) throw new HttpError(401, 'missing or wrong token');
      await route(req, res, url, cors);
    })().catch((err: unknown) => {
      if (res.headersSent) { res.end(); return; }
      const status = err instanceof HttpError ? err.status : 500;
      send(res, status, { ok: false, error: err instanceof Error ? err.message : String(err) }, cors);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  port = (server.address() as AddressInfo).port;

  return {
    port,
    url: `http://127.0.0.1:${port}`,
    store,
    close: () => new Promise<void>((resolve) => {
      clearInterval(sweep);
      hub.closeAll();
      server.closeAllConnections();
      server.close(() => resolve());
    }),
  };
}

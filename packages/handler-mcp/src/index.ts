import type { Annotation, AskAnswer, Handler, HandlerContext, HandlerResult, StatusUpdate } from '@agentic-ui/core';

/** The contents of `.agentic-ui/local.json`, imported by the dev-only setup code. */
export interface BridgeConfig {
  port: number;
  token: string;
  host?: string;
}

export interface McpHandlerOptions {
  /** Toolbar button text. Default "Send to Claude Code". */
  label?: string;
  /**
   * Where live status comes from. Default: an EventSource to the bridge with the token.
   * The extension passes a function returning a short-lived stream URL, because its
   * service worker can't hold an EventSource and the long-lived token must stay out of the page.
   */
  events?: false | (() => Promise<string>);
}

/** Request bodies stay under the bridge's 5 MB cap; screenshots make annotations large. */
export const MAX_REQUEST_BYTES = 4_500_000;

/** Splits a batch into chunks whose JSON stays under `maxBytes`. A single oversized annotation goes alone. */
export function chunkBySize(batch: Annotation[], maxBytes = MAX_REQUEST_BYTES): Annotation[][] {
  const chunks: Annotation[][] = [];
  let current: Annotation[] = [];
  let size = 20;
  for (const a of batch) {
    const n = JSON.stringify(a).length + 1;
    if (current.length > 0 && size + n > maxBytes) { chunks.push(current); current = []; size = 20; }
    current.push(a);
    size += n;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * Live status updates from the bridge over one shared EventSource. EventSource
 * replays missed events itself (Last-Event-ID); on errors it closes and retries
 * with backoff, asking for a fresh URL each time, so a stopped bridge doesn't
 * flood the console and an expired stream token is replaced.
 */
export function statusStream(getUrl: () => string | Promise<string>): { subscribe(cb: (u: StatusUpdate) => void): () => void } {
  return eventStream<StatusUpdate>(getUrl, 'status');
}

/**
 * One kind of the bridge's server-sent events ('status' for pins, 'feed' for the
 * side panel's Claude Code tab), with the reconnecting behavior described above.
 * `onOpen` runs on every (re)connection, so a caller can reload what it may have missed.
 */
export function eventStream<T>(getUrl: () => string | Promise<string>, event: string, onOpen?: () => void): { subscribe(cb: (data: T) => void): () => void } {
  const listeners = new Set<(data: T) => void>();
  let source: EventSource | null = null;
  let connecting = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let backoff = 2000;

  const retry = () => {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, 30_000);
  };

  async function connect(): Promise<void> {
    if (source || connecting || listeners.size === 0 || typeof EventSource === 'undefined') return;
    connecting = true;
    let url: string;
    try { url = await getUrl(); } catch { connecting = false; retry(); return; }
    connecting = false;
    if (source || listeners.size === 0) return;
    const es = new EventSource(url);
    source = es;
    es.onopen = () => { backoff = 2000; onOpen?.(); };
    es.addEventListener(event, (e) => {
      let data: T;
      try { data = JSON.parse((e as MessageEvent<string>).data) as T; } catch { return; }
      for (const fn of listeners) fn(data);
    });
    es.onerror = () => {
      if (es.readyState === EventSource.OPEN) return;
      es.close();
      source = null;
      retry();
    };
  }

  return {
    subscribe(cb) {
      listeners.add(cb);
      void connect();
      return () => {
        listeners.delete(cb);
        if (listeners.size === 0) {
          clearTimeout(retryTimer);
          source?.close();
          source = null;
        }
      };
    },
  };
}

/** Same shapes as adapter-react's StackFrame and Location, without depending on it. */
export interface ServerFrame { url: string; line: number; column: number; fn?: string }
export interface ResolvedFrame { file: string; line: number; column?: number }

export interface McpHandler extends Handler {
  /** Pass to `react({ resolveServerFrames })` so Server Components get source locations. */
  resolveServerFrames(frames: ServerFrame[]): Promise<Array<ResolvedFrame | null>>;
}

const NOT_RUNNING =
  "Couldn't reach the bridge. Start Claude Code in this project with the agentic-ui plugin (or the bridge from npm); it starts the bridge.";

/**
 * Sends annotations to the local bridge, where Claude Code picks them up over
 * MCP, and reports Claude's replies and resolved status back to the pins.
 */
export function mcp(config: BridgeConfig, options: McpHandlerOptions = {}): McpHandler {
  const base = `http://${config.host ?? '127.0.0.1'}:${config.port}`;

  async function request<T>(path: string, init: { method?: string; body?: unknown } = {}, timeoutMs = 5000): Promise<T> {
    const res = await fetch(`${base}${path}`, {
      method: init.method ?? 'GET',
      headers: { 'x-agentic-ui-token': config.token, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = (await res.json().catch(() => ({}))) as T & { error?: string };
    if (!res.ok) throw new Error(data.error ?? `bridge returned HTTP ${res.status}`);
    return data;
  }

  const stream = options.events === false
    ? null
    : statusStream(options.events ?? (() => `${base}/events?token=${encodeURIComponent(config.token)}`));

  const handler: McpHandler = {
    name: 'mcp',
    label: options.label ?? 'Send to Claude Code',
    schemaVersions: [1],
    twoWay: true,

    async available(): Promise<boolean> {
      try {
        await request('/health', {}, 1500);
        return true;
      } catch {
        return false;
      }
    },

    async send(batch: Annotation[], _ctx: HandlerContext): Promise<HandlerResult> {
      try {
        let accepted = 0;
        for (const chunk of chunkBySize(batch)) {
          accepted += (await request<{ accepted: number }>('/annotations', { method: 'POST', body: { annotations: chunk } }, 15_000)).accepted;
        }
        const n = batch.length;
        const already = n - accepted;
        return {
          ok: true,
          message: `Sent ${n} note${n === 1 ? '' : 's'} to Claude Code${already > 0 ? ` (${already} already there)` : ''}. If Claude doesn't start on ${n === 1 ? 'it' : 'them'}, ask it to fix the pending annotations.`,
        };
      } catch (err) {
        return { ok: false, message: err instanceof TypeError ? NOT_RUNNING : `Bridge error: ${(err as Error).message}` };
      }
    },

    onUpdate(cb: (u: StatusUpdate) => void): () => void {
      return stream ? stream.subscribe(cb) : () => {};
    },

    async sync(ids: string[]): Promise<StatusUpdate[]> {
      const out: StatusUpdate[] = [];
      for (let i = 0; i < ids.length; i += 50) {
        const chunk = ids.slice(i, i + 50).map(encodeURIComponent).join(',');
        out.push(...(await request<{ updates: StatusUpdate[] }>(`/annotations?ids=${chunk}`)).updates);
      }
      return out;
    },

    async answer(id: string, answer: AskAnswer): Promise<void> {
      await request(`/annotations/${encodeURIComponent(id)}/answer`, { method: 'POST', body: answer });
    },

    async followUp(id: string, text: string): Promise<StatusUpdate> {
      return (await request<{ update: StatusUpdate }>(`/annotations/${encodeURIComponent(id)}/followups`, { method: 'POST', body: { text } })).update;
    },

    async resolveServerFrames(frames: ServerFrame[]): Promise<Array<ResolvedFrame | null>> {
      try {
        const { locations } = await request<{ locations: Array<ResolvedFrame | null> }>('/resolve-frames', { method: 'POST', body: { frames } }, 3000);
        return locations;
      } catch {
        return frames.map(() => null);
      }
    },
  };
  if (!stream) delete handler.onUpdate;
  return handler;
}

/**
 * Builds the handler from the `<port>:<token>` value that `agentic-ui init` writes
 * to `.env.development.local` (VITE_AGENTIC_UI_BRIDGE or NEXT_PUBLIC_AGENTIC_UI_BRIDGE).
 * Returns null when the variable is missing or malformed, so the toolbar still works without the bridge.
 */
export function mcpFromEnv(value: string | undefined, options: McpHandlerOptions = {}): McpHandler | null {
  const m = value?.trim().match(/^(\d{1,5}):([A-Za-z0-9_-]{16,})$/);
  if (!m) return null;
  return mcp({ port: Number(m[1]), token: m[2]! }, options);
}

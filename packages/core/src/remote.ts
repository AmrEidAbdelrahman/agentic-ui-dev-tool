import type { Adapter, AdapterResult } from './types.js';

// In the Chrome extension the toolbar runs in an isolated world and adapters run
// in the page's main world. They share the DOM and `window.postMessage`, but no
// JavaScript objects. This module carries adapter calls between them.
//
// Page scripts can see and post these messages too, so each message carries a
// nonce set at injection. Nothing secret ever goes over this channel, and
// answers are treated as untrusted page data.

export type Side = 'main' | 'isolated';

interface Message {
  __agenticUI: string;          // nonce
  from: Side;
  id: number;
  op?: string;                  // set on requests
  payload?: unknown;
  result?: unknown;             // set on responses
  error?: string;
  reply?: true;
}

type Handler = (payload: unknown) => unknown | Promise<unknown>;

/** A request/response channel over window messages, between the two worlds of one page. */
export class WindowChannel {
  private seq = 0;
  private readonly waiting = new Map<number, { resolve(v: unknown): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }>();
  private readonly handlers = new Map<string, Handler>();
  private readonly listener = (e: MessageEvent) => void this.onMessage(e);

  constructor(
    private readonly nonce: string,
    private readonly side: Side,
    private readonly win: Window = window,
  ) {
    win.addEventListener('message', this.listener);
  }

  handle(op: string, fn: Handler): void {
    this.handlers.set(op, fn);
  }

  request<T>(op: string, payload?: unknown, timeoutMs = 1000): Promise<T> {
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting.delete(id); reject(new Error(`${op} timed out`)); }, timeoutMs);
      this.waiting.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.post({ __agenticUI: this.nonce, from: this.side, id, op, payload });
    });
  }

  close(): void {
    this.win.removeEventListener('message', this.listener);
    for (const w of this.waiting.values()) { clearTimeout(w.timer); w.reject(new Error('channel closed')); }
    this.waiting.clear();
  }

  private post(m: Message): void {
    this.win.postMessage(m, '*');
  }

  private async onMessage(e: MessageEvent): Promise<void> {
    if (e.source !== null && e.source !== this.win) return;
    const m = e.data as Message;
    if (!m || typeof m !== 'object' || m.__agenticUI !== this.nonce || m.from === this.side) return;
    if (m.reply) {
      const w = this.waiting.get(m.id);
      if (!w) return;
      this.waiting.delete(m.id);
      clearTimeout(w.timer);
      if (m.error) w.reject(new Error(m.error));
      else w.resolve(m.result);
      return;
    }
    const fn = m.op ? this.handlers.get(m.op) : undefined;
    if (!fn) return;
    const reply: Message = { __agenticUI: this.nonce, from: this.side, id: m.id, reply: true };
    try {
      reply.result = await fn(m.payload);
    } catch (err) {
      reply.error = err instanceof Error ? err.message : String(err);
    }
    this.post(reply);
  }
}

export const PROBE_ATTRIBUTE = 'data-agentic-ui-probe';

function token(): string {
  return Math.random().toString(36).slice(2, 10);
}

interface ResolveAnswer { result: AdapterResult | null; route?: string }

/**
 * Runs in the main world: answers `resolve`, `route` and `prepare` for the real adapters.
 * The element is found by a probe attribute the isolated world set on it.
 */
export function serveAdapters(channel: WindowChannel, adapters: Adapter[], doc: Document = document): void {
  const byName = new Map(adapters.map((a) => [a.name, a]));
  const detected = (a: Adapter) => { try { return a.detect(); } catch { return false; } };
  const route = () => {
    for (const a of adapters) {
      if (!detected(a)) continue;
      try { const r = a.route?.(); if (r) return r; } catch { /* ignore */ }
    }
    return undefined;
  };

  channel.handle('adapters', () => adapters.map((a) => a.name));
  channel.handle('resolve', async (p): Promise<ResolveAnswer> => {
    const { adapter, probe } = p as { adapter: string; probe: string };
    const a = byName.get(adapter);
    if (!a || !/^[a-z0-9]+$/.test(probe)) return { result: null };
    const el = doc.querySelector(`[${PROBE_ATTRIBUTE}-${probe}]`);
    if (!el || !detected(a)) return { result: null, ...withRoute(route()) };
    return { result: (await a.resolve(el)) ?? null, ...withRoute(route()) };
  });
  channel.handle('route', () => route() ?? null);
  channel.handle('prepare', async () => {
    await Promise.all(adapters.filter(detected).map((a) => Promise.resolve().then(() => a.prepare?.()).catch(() => {})));
    return route() ?? null;
  });
}

function withRoute(r: string | undefined): { route?: string } {
  return r ? { route: r } : {};
}

/**
 * Runs in the isolated world: one stand-in adapter per real adapter. `detect()`
 * returns true because the answer would need a round trip; `resolve()` returns
 * null when the real adapter didn't detect its framework. `route()` must be sync,
 * so it returns the route from the latest answer.
 */
export function remoteAdapters(channel: WindowChannel, names: string[], timeoutMs = 600): Adapter[] {
  const state: { route?: string } = {};
  const remember = (r: string | null | undefined) => { if (r) state.route = r; else delete state.route; };
  return names.map((name, i) => {
    const adapter: Adapter = {
      name,
      detect: () => true,
      async resolve(el: Element): Promise<AdapterResult | null> {
        const probe = token();
        const attr = `${PROBE_ATTRIBUTE}-${probe}`;
        el.setAttribute(attr, '');
        try {
          const answer = await channel.request<ResolveAnswer>('resolve', { adapter: name, probe }, timeoutMs);
          remember(answer?.route);
          return answer?.result ?? null;
        } catch {
          return null;
        } finally {
          el.removeAttribute(attr);
        }
      },
    };
    if (i === 0) {
      // One adapter carries the page-wide calls, so they run once per capture.
      adapter.route = () => state.route;
      adapter.prepare = async () => {
        try { remember(await channel.request<string | null>('prepare', undefined, 5000)); } catch { /* main world not ready */ }
      };
    }
    return adapter;
  });
}

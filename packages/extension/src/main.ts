// Runs in the page's main world, where React's fiber is visible. Answers adapter
// calls from the isolated world over window messages. Nothing secret reaches this
// world: Server Component frames are resolved by asking the content script, which
// relays to the bridge through the service worker.

import { attributes } from '@agentic-ui/adapter-attributes';
import { react } from '@agentic-ui/adapter-react';
import { vue } from '@agentic-ui/adapter-vue';
import { svelte } from '@agentic-ui/adapter-svelte';
import { angular } from '@agentic-ui/adapter-angular';
import { sanitizeUrl, serveAdapters, WindowChannel } from '@agentic-ui/core';
import type { FlowEventKind } from '@agentic-ui/core';
import type { PageProblem } from './flow/messages.js';

interface Win { __agenticUIExtStart?: (nonce: string) => void }
const w = window as unknown as Win;

let channel: WindowChannel | null = null;

// ---- Diagnostics: errors and page changes since the extension's script arrived ----

const errors: Array<{ message: string; source?: string; count: number; at: number }> = [];
const paths: string[] = [location.pathname];

/** The file and line of a stack frame or error event, without the origin or query string. */
function where(file: string | undefined, line?: number): string | undefined {
  if (!file) return undefined;
  try {
    const u = new URL(file, location.href);
    const name = u.pathname.split('/').filter(Boolean).pop() ?? u.pathname;
    return line ? `${name}:${line}` : name;
  } catch { return undefined; }
}

/**
 * Every problem in order, for a flow being recorded: errors, warnings, failed requests.
 * The content script asks for those after the last `seq` it saw.
 */
type Problem = PageProblem;
const problems: Problem[] = [];
let seq = 0;

const clean = (message: string) => message.replace(/\s+/g, ' ').trim().slice(0, 300);

function problem(kind: FlowEventKind, message: string, source?: string, request?: Problem['request']): void {
  const text = clean(message);
  if (!text) return;
  problems.push({ seq: ++seq, at: Date.now(), kind, message: text, ...(source ? { source } : {}), ...(request ? { request } : {}), page: location.pathname });
  if (problems.length > 300) problems.shift();
}

/** An address without its query string, and without the origin when it's this site. */
function shortUrl(url: string): string {
  let clean: string;
  try { clean = sanitizeUrl(new URL(url, location.href).href); } catch { return url.slice(0, 200); }
  return (clean.startsWith(location.origin) ? clean.slice(location.origin.length) || '/' : clean).slice(0, 200);
}

function failedRequest(method: string, url: string, status: number | null, why?: string): void {
  const u = shortUrl(url);
  problem('network', `${method} ${u} ${status ?? `failed${why ? `: ${why}` : ''}`}`, undefined, { method, url: u, status });
}

function record(message: string, source?: string): void {
  const text = clean(message);
  if (!text) return;
  problem('error', text, source);
  const same = errors.find((e) => e.message === text && e.source === source);
  if (same) { same.count++; same.at = Date.now(); return; }
  errors.push({ message: text, ...(source ? { source } : {}), count: 1, at: Date.now() });
  if (errors.length > 20) errors.shift();
}

const describeError = (v: unknown): { message: string; source?: string } => {
  if (v instanceof Error) {
    const m = /\(?((?:https?|webpack|file):[^\s)]+?):(\d+):\d+\)?/.exec(v.stack ?? '');
    return { message: `${v.name}: ${v.message}`, ...(m ? { source: where(m[1], Number(m[2])) } : {}) };
  }
  return { message: typeof v === 'string' ? v : (() => { try { return JSON.stringify(v); } catch { return String(v); } })() };
};

if (!(window as unknown as { __agenticUIDiag?: true }).__agenticUIDiag) {
  (window as unknown as { __agenticUIDiag?: true }).__agenticUIDiag = true;
  addEventListener('error', (e: Event) => {
    if (!(e instanceof ErrorEvent)) {
      // An image, script or stylesheet that didn't load (also in the note's "failed requests").
      const el = e.target as (Element & { src?: string; href?: string; currentSrc?: string }) | null;
      const url = el && (el.currentSrc || el.src || el.href);
      if (url && typeof url === 'string') failedRequest('GET', url, null, `${el.tagName.toLowerCase()} didn't load`);
      return;
    }
    const d = e.error ? describeError(e.error) : { message: e.message };
    record(d.message, d.source ?? where(e.filename, e.lineno));
  }, true);
  addEventListener('unhandledrejection', (e) => {
    const d = describeError(e.reason);
    record(`Unhandled promise rejection: ${d.message}`, d.source);
  });
  // console.error is how frameworks (React among them) report most problems.
  const original = console.error;
  console.error = function (...args: unknown[]) {
    try {
      const first = args.find((a) => a instanceof Error) as Error | undefined;
      const d = first ? describeError(first) : { message: args.map((a) => (typeof a === 'string' ? a : describeError(a).message)).join(' ') };
      record(d.message, d.source);
    } catch { /* never break the page's logging */ }
    return original.apply(this, args);
  };
  const originalWarn = console.warn;
  console.warn = function (...args: unknown[]) {
    try { problem('warning', args.map((a) => (typeof a === 'string' ? a : describeError(a).message)).join(' ')); } catch { /* never break logging */ }
    return originalWarn.apply(this, args);
  };
  // Requests that fail or answer 400 and up. Only the method, address and status are kept.
  const originalFetch = window.fetch;
  window.fetch = async function (this: unknown, ...args: Parameters<typeof fetch>) {
    const [input, init] = args;
    let method = 'GET';
    let url = '';
    try {
      method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
      url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    } catch { /* report what we can */ }
    try {
      const res = await originalFetch.apply(this, args);
      if (res.status >= 400) failedRequest(method, url, res.status);
      return res;
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) failedRequest(method, url, null, err instanceof Error ? err.message : undefined);
      throw err;
    }
  } as typeof fetch;
  const xhrOpen = XMLHttpRequest.prototype.open;
  const xhrSend = XMLHttpRequest.prototype.send;
  const xhrInfo = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: unknown[]) {
    try { xhrInfo.set(this, { method: String(args[0]).toUpperCase(), url: String(args[1]) }); } catch { /* ignore */ }
    return (xhrOpen as (...a: unknown[]) => void).apply(this, args);
  } as typeof XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, ...args: Parameters<XMLHttpRequest['send']>) {
    let aborted = false;
    this.addEventListener('abort', () => { aborted = true; });
    this.addEventListener('loadend', () => {
      const info = xhrInfo.get(this);
      if (!info || aborted) return;
      if (this.status >= 400) failedRequest(info.method, info.url, this.status);
      else if (this.status === 0) failedRequest(info.method, info.url, null);
    });
    return xhrSend.apply(this, args);
  };
  // Single-page apps change pages without loading one: note each new path.
  const visit = () => { if (paths.at(-1) !== location.pathname) { paths.push(location.pathname); if (paths.length > 20) paths.shift(); } };
  for (const name of ['pushState', 'replaceState'] as const) {
    const fn = history[name];
    history[name] = function (this: History, ...args: Parameters<History['pushState']>) {
      const r = fn.apply(this, args);
      visit();
      return r;
    };
  }
  addEventListener('popstate', visit);
}

/** Reads a dotted global path such as `__APP__.version`. Only strings, numbers and booleans come back. */
function readGlobal(path: string): string | null {
  let v: unknown = window;
  for (const part of path.split('.')) {
    if (!/^[\w$]+$/.test(part) || v === null || typeof v !== 'object') return null;
    v = (v as Record<string, unknown>)[part];
  }
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v).slice(0, 80) : null;
}

if (!w.__agenticUIExtStart) {
  w.__agenticUIExtStart = (nonce: string) => {
    // A later injection (the toolbar mounted again) replaces the channel and its nonce.
    channel?.close();
    const ch = new WindowChannel(nonce, 'main');
    channel = ch;
    // Attributes first: on a staging build tagged by @agentic-ui/build-plugin, component names are
    // minified, so data-component names must win. Untagged pages fall through to the framework adapters.
    const adapters = [
      attributes(),
      react({ resolveServerFrames: (frames) => ch.request('frames', frames, 3000).then((r) => r as never, () => frames.map(() => null)) }),
      // Each reads its framework's development build; detect() keeps the others out of the way.
      vue(),
      svelte(),
      angular(),
    ];
    serveAdapters(ch, adapters);
    ch.handle('global', (p) => (typeof p === 'string' ? readGlobal(p) : null));
    // Paths before the current one; the content script adds the referrer.
    ch.handle('diagnostics', () => ({ errors: errors.slice(), paths: paths.slice(0, -1) }));
    // Problems after the given sequence number, for a flow being recorded.
    ch.handle('problems', (after) => problems.filter((p) => p.seq > Number(after ?? 0)));
  };
}

// The service worker's side of "Keep the last 3 minutes": stores each tab's pieces,
// drops what's beyond 3 minutes of activity or over 10 MB, and turns a time range of them into a
// flow (a replay with no video) for the Replay tab in the side panel.

import { sanitizeUrl, type FlowEvent } from '@agentic-ui/core';
import { addProblems, KEPT_BYTES_MAX, KEPT_TABS_MAX, keptKey, keptToDrop, NO_PROBLEMS, PROBLEM_TAG, sliceReplay, type FlowLog, type KeptMeta, type PageProblem } from './messages.js';
import type { KeptBatch, KeptReply, KeptState, KeptStats } from './recorder.js';
import { gzip } from './packing.js';
import { clearKept, deleteKept, deleteKeptCss, keptEvents, putFlow, putKept, putKeptCss, putReplayEvents, type FlowRecord } from './store.js';

interface RrEvent { type: number; timestamp: number; data: any } // eslint-disable-line @typescript-eslint/no-explicit-any

// One tab's writes at a time, in order.
const queues = new Map<number, Promise<unknown>>();
function queue<T>(tab: number, fn: () => Promise<T>): Promise<T> {
  const next = (queues.get(tab) ?? Promise.resolve()).then(fn, fn);
  queues.set(tab, next.catch(() => {}));
  return next;
}
let seq = Date.now() * 1000;

export async function keptMeta(tab: number): Promise<KeptMeta | undefined> {
  return (await chrome.storage.session.get(keptKey(tab)))[keptKey(tab)] as KeptMeta | undefined;
}

/**
 * Stores a tab's batches, compressed, and each stylesheet once; then drops pieces beyond
 * 3 minutes of activity or the size cap, and stylesheets no piece left refers to. Answers
 * the stylesheets it was referred to but doesn't have, for the page to send again.
 */
export function addKept(tab: number, origin: string, page: { url: string; title: string }, batches: KeptBatch[]): Promise<KeptReply> {
  return queue(tab, async () => {
    const existing = await keptMeta(tab);
    const meta: KeptMeta = existing ?? { origin, pieces: [], css: {}, state: 'on', at: 0 };
    meta.css ??= {};
    // Another site in the same tab: its minutes aren't this site's.
    if (meta.origin !== origin) { await deleteKept(tab); meta.origin = origin; meta.pieces = []; meta.css = {}; }
    const missing = new Set<string>();
    let snapshot = false;
    for (const b of batches) {
      if (typeof b?.json !== 'string' || typeof b.piece !== 'number' || !Array.isArray(b.css)) continue;
      // The rest of a piece whose start isn't here (the kept minutes were cleared): of no use
      // without its snapshot, so the page takes a new one.
      if (!b.first && !meta.pieces.some((p) => p.start === b.piece)) { snapshot = true; continue; }
      const sheets = Object.entries(b.sheets ?? {}).filter(([hash, text]) => typeof text === 'string' && /^[0-9a-f]{16}$/.test(hash) && !meta.css![hash]);
      if (sheets.length) {
        const packed = await Promise.all(sheets.map(async ([hash, text]) => ({ hash, text, data: await gzip(text) })));
        await putKeptCss(tab, packed.map(({ hash, data }) => ({ hash, data })));
        for (const c of packed) meta.css![c.hash] = { bytes: c.text.length, stored: c.data.size };
      }
      const data = await gzip(b.json);
      await putKept(tab, b.piece, seq++, data);
      const refs = b.css.filter((h) => typeof h === 'string');
      for (const h of refs) if (!meta.css![h]) missing.add(h);
      const piece = meta.pieces.find((p) => p.start === b.piece);
      const bytes = Number(b.bytes) || 0;
      const active = Math.max(0, Number(b.active) || 0);
      if (piece) {
        piece.bytes += bytes;
        piece.stored = (piece.stored ?? 0) + data.size;
        piece.active = (piece.active ?? 0) + active;
        piece.css = [...new Set([...(piece.css ?? []), ...refs])];
      } else meta.pieces.push({ start: b.piece, bytes, stored: data.size, active, css: refs });
    }
    // The size cap counts what's stored: compressed pieces, and the stylesheets they share.
    const cssStored = Object.values(meta.css).reduce((n, c) => n + c.stored, 0);
    const drop = keptToDrop(meta.pieces.map((p) => ({ start: p.start, bytes: p.stored ?? p.bytes, active: p.active })), KEPT_BYTES_MAX - cssStored);
    if (drop.length) {
      await deleteKept(tab, drop);
      meta.pieces = meta.pieces.filter((p) => !drop.includes(p.start));
      const used = new Set(meta.pieces.flatMap((p) => p.css ?? []));
      const unused = Object.keys(meta.css).filter((h) => !used.has(h));
      if (unused.length) { await deleteKeptCss(tab, unused); for (const h of unused) delete meta.css[h]; }
    }
    const last = batches.at(-1)?.stats;
    if (last) meta.stats = last;
    meta.at = Date.now();
    meta.page = { url: sanitizeUrl(page.url), title: String(page.title ?? '').slice(0, 200) };
    await chrome.storage.session.set({ [keptKey(tab)]: meta });
    // Only a tab kept for the first time can take the count over the limit.
    if (!existing) await dropOtherTabs(tab);
    return { ...(missing.size ? { missing: [...missing] } : {}), ...(snapshot ? { snapshot } : {}) };
  });
}

/** At most KEPT_TABS_MAX tabs: the ones written to longest ago go. */
async function dropOtherTabs(current: number): Promise<void> {
  const all = await chrome.storage.session.get(null);
  const tabs = Object.entries(all).filter(([k]) => k.startsWith('kept:')).map(([k, v]) => ({ tab: Number(k.slice(5)), at: (v as KeptMeta).at }))
    .filter((t) => t.tab !== current).sort((a, b) => b.at - a.at);
  for (const t of tabs.slice(KEPT_TABS_MAX - 1)) await forgetKept(t.tab);
}

export async function setKeptState(tab: number, origin: string, state: KeptState, stats?: KeptStats): Promise<void> {
  await queue(tab, async () => {
    const meta: KeptMeta = (await keptMeta(tab)) ?? { origin, pieces: [], css: {}, state, at: Date.now() };
    meta.state = state;
    if (stats && typeof stats === 'object') meta.stats = stats;
    await chrome.storage.session.set({ [keptKey(tab)]: meta });
  });
}

export async function forgetKept(tab: number): Promise<void> {
  await deleteKept(tab).catch(() => {});
  await chrome.storage.session.remove(keptKey(tab));
}

/** The Replay tab's Clear: every tab's kept minutes go, each after the writes already queued for it. */
export async function clearAllKept(): Promise<number[]> {
  const all = await chrome.storage.session.get(null);
  const tabs = Object.keys(all).filter((k) => k.startsWith('kept:')).map((k) => Number(k.slice(5)));
  await Promise.all(tabs.map((t) => queue(t, () => forgetKept(t))));
  return tabs;
}

/** A browser restart: tab IDs start again, so nothing kept belongs to a tab any more. */
export async function resetKept(): Promise<void> {
  await clearKept().catch(() => {});
  const all = await chrome.storage.session.get(null);
  await chrome.storage.session.remove(Object.keys(all).filter((k) => k.startsWith('kept:')));
}

/**
 * The flow for a range of a tab's kept minutes: the events from the snapshot the range
 * starts in up to its end, and the page's problems in the range. Saved like a recorded
 * flow, with `kept` set and no video.
 */
export async function makeKeptFlow(tab: number, from: number, to: number): Promise<FlowRecord> {
  if (!(to > from)) throw new Error('Pick a start before the end.');
  const meta = await keptMeta(tab);
  if (!meta) throw new Error('Nothing is kept for this tab.');
  const all = (await keptEvents<RrEvent>(tab)).sort((a, b) => a.timestamp - b.timestamp);
  // Exactly the range: the lead-in from the snapshot before it is folded into its start.
  const events = sliceReplay(all, from, to);
  const problems: PageProblem[] = all
    .filter((e) => e.type === 5 && e.data?.tag === PROBLEM_TAG && e.timestamp >= from && e.timestamp <= to)
    .map((e, i) => ({ seq: i + 1, at: e.timestamp, ...e.data.payload }));
  if (!events.length) throw new Error('The kept minutes have no snapshot of the page yet. Wait a few seconds and try again.');
  const log: FlowLog = addProblems({ events: [] as FlowEvent[], counts: { ...NO_PROBLEMS } }, from, problems);
  const first = events.find((e) => e.type === 4)!;
  const flow: FlowRecord = {
    id: crypto.randomUUID(),
    origin: meta.origin,
    startedAt: from,
    durationMs: to - from,
    mimeType: '',
    bytes: JSON.stringify(events).length,
    width: Number(first.data?.width) || 0,
    height: Number(first.data?.height) || 0,
    page: { url: sanitizeUrl(String(first.data?.href ?? meta.page?.url ?? meta.origin)), title: meta.page?.title ?? '' },
    replay: true,
    kept: true,
    events: log.events,
    counts: log.counts,
  };
  await putFlow(flow);
  await putReplayEvents(flow.id, 0, events);
  return flow;
}

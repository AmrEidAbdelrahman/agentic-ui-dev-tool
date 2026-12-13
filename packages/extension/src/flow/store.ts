import type { FlowCounts, FlowEvent } from '@agentic-ui/core';
import { gunzip, unpackJson } from './packing.js';

// Flow recordings, in the extension's IndexedDB: too big for chrome.storage, and a
// Blob store survives the service worker stopping. Shared by the offscreen recorder
// (writes chunks as they arrive) and extension pages (play and send).
//
//   flows   FlowRecord by id
//   chunks  { flow, seq, blob } by [flow, seq]
//   replay  { flow, seq, events } by [flow, seq]: rrweb events, for "Video + replay"
//   kept    { tab, piece, seq, data } by [tab, piece, seq]: the last minutes of a tab (Replay tab),
//           each batch packed (packing.ts): gzip'd JSON with stylesheets as references
//   keptCss { tab, hash, data } by [tab, hash]: those stylesheets, gzip'd, once per tab

export interface FlowRecord {
  id: string;
  origin: string;
  startedAt: number;
  /** Set when the recording stopped. */
  durationMs?: number;
  mimeType: string;
  bytes: number;
  width: number;
  height: number;
  /** Why it stopped, when it wasn't the Stop button: 'limit', 'tab-closed', 'ended'. */
  endedBy?: string;
  /** Where the recording started: address without query or hash, and the page title. */
  page: { url: string; title: string };
  /** Set once it's filed as an issue. */
  issue?: { key: string; url: string };
  /** Set once it's sent to Claude Code: the flow's annotation ID. */
  claude?: { note: string };
  /** Set once it's posted to Slack: the message. */
  slack?: { url: string };
  /** Problems on the page while recording, and how many of each. */
  events?: FlowEvent[];
  counts?: FlowCounts;
  /** Recorded with "Video + replay": the page's DOM events are in the replay store. */
  replay?: boolean;
  /** Made from the minutes kept in the browser (Replay tab): a replay with no video. */
  kept?: boolean;
}

/**
 * A recording with only a replay of the page: one made from the kept minutes, or a flow
 * recorded where the tab can't be captured (Firefox). Its `mimeType` is empty.
 */
export const videoless = (f: Pick<FlowRecord, 'kept' | 'mimeType'>): boolean => !!f.kept || f.mimeType === '';

/** e.g. flow-2026-11-14-0420.mp4, in UTC. */
export function flowFileName(f: Pick<FlowRecord, 'startedAt' | 'mimeType'>): string {
  const stamp = new Date(f.startedAt).toISOString().slice(0, 16).replace('T', '-').replace(':', '');
  return `flow-${stamp}.${f.mimeType.startsWith('video/mp4') ? 'mp4' : 'webm'}`;
}

const DB = 'agentic-ui-flows';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 4);
    req.onupgradeneeded = (e) => {
      if (e.oldVersion < 1) {
        req.result.createObjectStore('flows', { keyPath: 'id' });
        req.result.createObjectStore('chunks', { keyPath: ['flow', 'seq'] });
      }
      if (e.oldVersion < 2) req.result.createObjectStore('replay', { keyPath: ['flow', 'seq'] });
      if (e.oldVersion < 3) req.result.createObjectStore('kept', { keyPath: ['tab', 'piece', 'seq'] });
      // 4: kept batches are packed, and stylesheets stored once. The minutes kept before are dropped.
      if (e.oldVersion < 4) {
        if (e.oldVersion >= 3) req.transaction!.objectStore('kept').clear();
        req.result.createObjectStore('keptCss', { keyPath: ['tab', 'hash'] });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const t = db.transaction(stores, mode);
      const req = fn(t);
      t.oncomplete = () => resolve(req ? req.result : undefined);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

export const putFlow = (f: FlowRecord) => tx(['flows'], 'readwrite', (t) => { t.objectStore('flows').put(f); });

/** A site's finished recordings that haven't been filed, sent or discarded, newest first. */
export async function unsentFlows(origin: string): Promise<FlowRecord[]> {
  const all = (await tx<FlowRecord[]>(['flows'], 'readonly', (t) => t.objectStore('flows').getAll())) ?? [];
  return all.filter((f) => f.origin === origin && f.durationMs !== undefined && !f.issue && !f.claude && !f.slack).sort((a, b) => b.startedAt - a.startedAt);
}

/** The newest of them. */
export async function unsentFlow(origin: string): Promise<FlowRecord | null> {
  return (await unsentFlows(origin))[0] ?? null;
}

export const getFlow = (id: string) => tx<FlowRecord | undefined>(['flows'], 'readonly', (t) => t.objectStore('flows').get(id));

export const putChunk = (flow: string, seq: number, blob: Blob) => tx(['chunks'], 'readwrite', (t) => { t.objectStore('chunks').put({ flow, seq, blob }); });

/** The whole video, or null when no chunks were saved. */
export async function flowVideo(id: string): Promise<Blob | null> {
  const [flow, rows] = await Promise.all([
    getFlow(id),
    tx<Array<{ blob: Blob }>>(['chunks'], 'readonly', (t) => t.objectStore('chunks').getAll(IDBKeyRange.bound([id, 0], [id, Infinity]))),
  ]);
  if (!rows?.length) return null;
  return new Blob(rows.map((r) => r.blob), { type: flow?.mimeType ?? rows[0]!.blob.type });
}

/** Adds a batch of the replay's events. `seq` orders the batches. */
export const putReplayEvents = (flow: string, seq: number, events: unknown[]) => tx(['replay'], 'readwrite', (t) => { t.objectStore('replay').put({ flow, seq, events }); });

/** The replay's events in order, or null when the flow has none. */
export async function flowReplayEvents<E = unknown>(id: string): Promise<E[] | null> {
  const rows = await tx<Array<{ events: E[] }>>(['replay'], 'readonly', (t) => t.objectStore('replay').getAll(IDBKeyRange.bound([id, 0], [id, Infinity])));
  if (!rows?.length) return null;
  return rows.flatMap((r) => r.events);
}

/** Drops the video and the replay but keeps the record (which issue it went to). */
export const deleteFlowVideo = (id: string) => tx(['chunks', 'replay'], 'readwrite', (t) => {
  t.objectStore('chunks').delete(IDBKeyRange.bound([id, 0], [id, Infinity]));
  t.objectStore('replay').delete(IDBKeyRange.bound([id, 0], [id, Infinity]));
});

export const deleteFlow = (id: string) => tx(['flows', 'chunks', 'replay'], 'readwrite', (t) => {
  t.objectStore('flows').delete(id);
  t.objectStore('chunks').delete(IDBKeyRange.bound([id, 0], [id, Infinity]));
  t.objectStore('replay').delete(IDBKeyRange.bound([id, 0], [id, Infinity]));
});

// ---- Kept: the last minutes of a tab ----

const keptRange = (tab: number, piece?: number) => piece === undefined
  ? IDBKeyRange.bound([tab, -Infinity, -Infinity], [tab, Infinity, Infinity])
  : IDBKeyRange.bound([tab, piece, -Infinity], [tab, piece, Infinity]);

/** Stores one packed batch (gzip'd JSON). */
export const putKept = (tab: number, piece: number, seq: number, data: Blob) =>
  tx(['kept'], 'readwrite', (t) => { t.objectStore('kept').put({ tab, piece, seq, data }); });

/** Stores stylesheets (gzip'd) the tab's batches refer to. */
export const putKeptCss = (tab: number, sheets: Array<{ hash: string; data: Blob }>) =>
  tx(['keptCss'], 'readwrite', (t) => { for (const c of sheets) t.objectStore('keptCss').put({ tab, hash: c.hash, data: c.data }); });

export const deleteKeptCss = (tab: number, hashes: string[]) =>
  tx(['keptCss'], 'readwrite', (t) => { for (const h of hashes) t.objectStore('keptCss').delete([tab, h]); });

/** A tab's kept events, oldest first, unpacked: stylesheets back in place. */
export async function keptEvents<E = unknown>(tab: number): Promise<E[]> {
  const [rows, sheets] = await Promise.all([
    tx<Array<{ data: Blob }>>(['kept'], 'readonly', (t) => t.objectStore('kept').getAll(keptRange(tab))),
    tx<Array<{ hash: string; data: Blob }>>(['keptCss'], 'readonly', (t) => t.objectStore('keptCss').getAll(IDBKeyRange.bound([tab, ''], [tab, '\uffff']))),
  ]);
  const css = new Map(await Promise.all((sheets ?? []).map(async (c) => [c.hash, await gunzip(c.data)] as const)));
  const out: E[] = [];
  for (const r of rows ?? []) {
    if (!(r.data instanceof Blob)) continue;
    out.push(...unpackJson<E[]>(await gunzip(r.data), css));
  }
  return out;
}

/** Drops some of a tab's pieces, or all of them (and its stylesheets). */
export const deleteKept = (tab: number, pieces?: number[]) => tx(['kept', 'keptCss'], 'readwrite', (t) => {
  const store = t.objectStore('kept');
  if (!pieces) {
    store.delete(keptRange(tab));
    t.objectStore('keptCss').delete(IDBKeyRange.bound([tab, ''], [tab, '\uffff']));
  } else for (const p of pieces) store.delete(keptRange(tab, p));
});

/** Every kept tab's data: after a browser restart, tab IDs start again. */
export const clearKept = () => tx(['kept', 'keptCss'], 'readwrite', (t) => { t.objectStore('kept').clear(); t.objectStore('keptCss').clear(); });

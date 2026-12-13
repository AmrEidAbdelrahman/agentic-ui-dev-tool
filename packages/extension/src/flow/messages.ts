// Messages between the service worker and the offscreen recorder, and the flow's
// problem log as it travels from the page to the service worker.
import type { FlowCounts, FlowEvent, FlowEventKind } from '@agentic-ui/core';
import type { FlowRecord } from './store.js';

/** A problem as the page's main world records it (main.ts). */
export interface PageProblem {
  seq: number;
  /** When, in ms since the epoch. */
  at: number;
  kind: FlowEventKind;
  message: string;
  source?: string;
  request?: { method: string; url: string; status: number | null };
  page: string;
}

/** chrome.storage.session `flow-log:<flowId>`: the problems so far. */
export interface FlowLog { events: FlowEvent[]; counts: FlowCounts; lastT?: number }
export const flowLogKey = (id: string) => `flow-log:${id}`;
export const NO_PROBLEMS: FlowCounts = { error: 0, warning: 0, network: 0 };
/** Listed in full up to this many; counted after. */
export const FLOW_EVENTS_MAX = 500;

/** Adds the page's problems to the log. The same problem again within a second is counted, not listed. */
export function addProblems(log: FlowLog, startedAt: number, problems: PageProblem[]): FlowLog {
  const events = log.events.slice();
  const counts = { ...log.counts };
  let lastT = log.lastT;
  for (const p of problems) {
    const t = Math.max(0, p.at - startedAt);
    counts[p.kind]++;
    const last = events.at(-1);
    if (last && lastT !== undefined && last.kind === p.kind && last.message === p.message && last.source === p.source && t - lastT <= 1000) {
      events[events.length - 1] = { ...last, count: last.count + 1 };
    } else if (events.length < FLOW_EVENTS_MAX) {
      events.push({ t, kind: p.kind, message: p.message, count: 1, ...(p.source ? { source: p.source } : {}), ...(p.request ? { request: p.request } : {}), page: p.page });
    }
    lastT = t;
  }
  return { events, counts, ...(lastT !== undefined ? { lastT } : {}) };
}

export interface FlowStartRequest {
  id: string;
  origin: string;
  page: { url: string; title: string };
  streamId: string;
  /** Video size in pixels: the tab's viewport times its device pixel ratio, capped. */
  width: number;
  height: number;
  /** Stops on its own after this long. */
  maxMs: number;
  /** Also records the page's DOM for a replay. */
  replay?: boolean;
}

export type FlowStopReply = { ok: true; flow: FlowRecord } | { ok: false; message: string };

export type OffscreenMessage =
  | { target: 'offscreen'; type: 'start'; req: FlowStartRequest }
  | { target: 'offscreen'; type: 'stop'; endedBy?: string }
  /** Chrome's built-in model, for Chrome versions without the Prompt API in service workers. */
  | { target: 'offscreen'; type: 'ai-status' }
  | { target: 'offscreen'; type: 'ai-run'; req: { system: string; user: string; image?: string; schema: unknown } };

/** What a connector's flow action (`Connector.flow`) returns: `{ id, title, description, steps }` in. */
export type FlowFileReply =
  /** `recordingKept`: the video wasn't attached, so it's still in the browser to download. */
  | { ok: true; message: string; key?: string; link?: string; recordingKept: boolean }
  | { ok: false; message: string; fix?: 'settings' };

/** chrome.storage.session `flow:<tabId>`: the recording in that tab. */
export interface FlowSession { id: string; origin: string; startedAt: number; counts?: FlowCounts; replay?: boolean }
export const flowSessionKey = (tabId: number) => `flow:${tabId}`;

/** The longest flow, so the video stays small enough to attach to an issue. */
export const FLOW_MAX_MS = 5 * 60_000;

/** The video size for a viewport: device pixels, at most 1920×1080, even numbers (H.264 needs them). */
export function videoSize(viewport: { width: number; height: number; dpr: number }): { width: number; height: number } {
  let w = viewport.width * viewport.dpr;
  let h = viewport.height * viewport.dpr;
  const scale = Math.min(1, 1920 / Math.max(w, h), 1080 / Math.min(w, h));
  w = Math.max(2, Math.round((w * scale) / 2) * 2);
  h = Math.max(2, Math.round((h * scale) / 2) * 2);
  return { width: w, height: h };
}

// ---- Kept: the last minutes of a tab (Replay tab) ----

/**
 * How much the Replay tab keeps: 3 minutes of activity, not of clock time. Activity is
 * what the tester does (mouse, clicks, scrolling, typing, page loads); a pause longer
 * than ACTIVE_GAP_MAX counts as that long, so an idle tab keeps what came before.
 */
export const KEPT_ACTIVE_MS = 3 * 60_000;
/** A new piece (with its own snapshot) starts after this much activity. */
export const KEPT_PIECE_ACTIVE_MS = 30_000;
/** The longest a pause between two of the tester's actions counts for. */
export const ACTIVE_GAP_MAX = 5_000;

// rrweb's incremental sources that are the tester acting: mouse move and interaction,
// scroll, viewport resize, input, touch move, drag, selection.
const USER_SOURCES = new Set([1, 2, 3, 4, 5, 6, 12, 14]);

/** Whether an rrweb event is the tester doing something (or a page load), as opposed to the page changing by itself. */
export function isActivity(e: { type: number; data?: { source?: number } }): boolean {
  return e.type === 4 || (e.type === 3 && USER_SOURCES.has(Number(e.data?.source)));
}

/**
 * Activity time along a recording: each timestamp's position once pauses between the
 * tester's actions are shortened to ACTIVE_GAP_MAX. `pos` maps a timestamp to it, `at`
 * maps back. Used to measure pieces and to draw the Replay tab's timeline.
 */
export function activityClock(events: Array<{ type: number; timestamp: number; data?: { source?: number } }>): { total: number; pos(ts: number): number; at(pos: number): number } {
  // Anchors: [timestamp, position] at each action; between two, time maps linearly.
  const anchors: Array<[number, number]> = [];
  for (const e of events) {
    if (!isActivity(e)) continue;
    const last = anchors.at(-1);
    if (!last) { anchors.push([e.timestamp, 0]); continue; }
    if (e.timestamp <= last[0]) continue;
    anchors.push([e.timestamp, last[1] + Math.min(e.timestamp - last[0], ACTIVE_GAP_MAX)]);
  }
  const first = events[0]?.timestamp ?? 0;
  const lastTs = events.at(-1)?.timestamp ?? first;
  if (!anchors.length) anchors.push([first, 0]);
  // What happens after the last action (a spinner, an error) still gets its place, up to the same limit.
  const tail = anchors.at(-1)!;
  if (lastTs > tail[0]) anchors.push([lastTs, tail[1] + Math.min(lastTs - tail[0], ACTIVE_GAP_MAX)]);
  const head = anchors[0]!;
  if (first < head[0]) anchors.unshift([first, -Math.min(head[0] - first, ACTIVE_GAP_MAX)]);
  const shift = -anchors[0]![1];
  for (const a of anchors) a[1] += shift;
  const lerp = (x: number, i: 0 | 1, j: 0 | 1) => {
    if (x <= anchors[0]![i]) return anchors[0]![j];
    for (let k = 1; k < anchors.length; k++) {
      const [a, b] = [anchors[k - 1]!, anchors[k]!];
      if (x <= b[i]) return b[i] === a[i] ? b[j] : a[j] + ((x - a[i]) / (b[i] - a[i])) * (b[j] - a[j]);
    }
    return anchors.at(-1)![j];
  };
  return { total: anchors.at(-1)![1], pos: (ts) => lerp(ts, 0, 1), at: (p) => lerp(p, 1, 0) };
}

/** A page whose full snapshot is bigger than this isn't kept: every new piece would store it again. */
export const KEPT_SNAPSHOT_MAX = 4 * 1024 * 1024;
/** The tag of a page problem stored in the kept recording as an rrweb custom event. */
export const PROBLEM_TAG = 'agentic-ui-problem';

/** The most kept for one tab; the oldest pieces go first. */
export const KEPT_BYTES_MAX = 10 * 1024 * 1024;
/** Tabs kept at once; the one used longest ago is dropped. */
export const KEPT_TABS_MAX = 3;

/** chrome.storage.session `kept:<tabId>`: what's kept for a tab, and whether it's recording. */
export interface KeptMeta {
  origin: string;
  /**
   * Each piece: when its snapshot was taken, its size before (`bytes`) and after compression
   * (`stored`), how much activity it holds (ms), and the stylesheets it refers to.
   */
  pieces: Array<{ start: number; bytes: number; stored?: number; active: number; css?: string[] }>;
  /** Stylesheets stored once for the tab, by hash: size before and after compression. */
  css?: Record<string, { bytes: number; stored: number }>;
  /** 'on', or why it's paused: hidden, busy, too-large. */
  state: import('./recorder.js').KeptState;
  /** Last write, ms since the epoch. */
  at: number;
  /** Where the tab is: address without query or hash, and its title. */
  page?: { url: string; title: string };
  /** What keeping the page costs, as the page last measured it (Replay tab's Cost section). */
  stats?: import('./recorder.js').KeptStats;
}
export const keptKey = (tabId: number) => `kept:${tabId}`;

/**
 * Pieces to drop: counting back from the newest, everything older than the piece that
 * reaches 3 minutes of activity; then the oldest until under the size cap. Clock time
 * plays no part: an idle tab keeps its last 3 minutes of activity however old.
 */
export function keptToDrop(pieces: Array<{ start: number; bytes: number; active: number }>, budget = KEPT_BYTES_MAX): number[] {
  const newest = pieces.slice().sort((a, b) => b.start - a.start);
  const drop = new Set<number>();
  let active = 0;
  let bytes = 0;
  newest.forEach((p, i) => {
    if (active >= KEPT_ACTIVE_MS) { drop.add(p.start); return; }
    // The newest piece always stays, even when it alone is over the size cap.
    if (i > 0 && bytes + p.bytes > budget) { drop.add(p.start); active = KEPT_ACTIVE_MS; return; }
    active += p.active;
    bytes += p.bytes;
  });
  return [...drop];
}

// rrweb sources that are the tester moving or pointing, not the page changing: mouse move,
// mouse interaction, touch move, drag, selection.
const POINTER_SOURCES = new Set([1, 2, 6, 12, 14]);

/**
 * The events that replay exactly `from`..`to` (ms since the epoch). A replay has to start
 * from a full snapshot, which can be up to a piece earlier than `from`: everything between
 * that snapshot and `from` is moved to `from`, so the page is in the right state at the
 * replay's first moment and no lead-in plays. The tester's pointer in the lead-in is
 * dropped (it would flash past). Problems stored as custom events are left out: callers
 * take them separately. Empty when nothing before `to` has a snapshot.
 */
export function sliceReplay<E extends { type: number; timestamp: number; data?: any }>(events: E[], from: number, to: number): E[] { // eslint-disable-line @typescript-eslint/no-explicit-any
  let start = -1;
  for (let i = 0; i < events.length; i++) {
    if (events[i]!.type !== 4) continue;
    if (events[i]!.timestamp <= from || start < 0) start = i;
    if (events[i]!.timestamp > from) break;
  }
  if (start < 0) return [];
  const out: E[] = [];
  for (const e of events.slice(start)) {
    if (e.timestamp > to) break;
    if (e.type === 5 && e.data?.tag === PROBLEM_TAG) continue;
    if (e.timestamp >= from) { out.push(e); continue; }
    if (e.type === 3 && POINTER_SOURCES.has(Number(e.data?.source))) continue;
    out.push({ ...e, timestamp: from });
  }
  return out.some((e) => e.type === 2) ? out : [];
}

// The page's DOM, recorded with rrweb in the content script, for two uses that share
// one rrweb session (rrweb can only record once per page):
//
//   flow  "Video + replay": from Flow to Stop, next to the video.
//   kept  "Keep the last 3 minutes" (a site setting): always on while the toolbar is on
//         the page, cut into pieces of 30 seconds of activity that each start with a
//         full snapshot, so the service worker can drop old pieces and still replay
//         from any of them. Activity is the tester acting (see isActivity); clock time
//         doesn't count, so an idle tab doesn't push out what happened before.
//
// Each page load starts again with a full snapshot. What's never recorded: input values
// (masked as *), anything marked private ([data-private], .data-private, or the ignore
// attribute notes already respect), and the extension's own toolbar.
//
// The kept recording has limits so it stays cheap on any page:
//   - nothing is recorded while the tester is idle: 5 seconds after their last action it
//     stops, and their next one starts it again with a fresh snapshot;
//   - paused while the tab is hidden;
//   - a page whose snapshot is over 4 MB isn't kept at all;
//   - a page changing more than 300 times a second for 5 seconds pauses it for 30 seconds;
//   - mouse moves and scrolls are sampled, and batches go out every 2 seconds.
// The service worker adds the rest: 3 minutes of activity and 10 MB per tab.

import { record } from '@rrweb/record';
import { DEFAULT_IGNORE_ATTRIBUTE, PAGE_LOAD_TAG } from '@agentic-ui/core';
import { packJson } from './packing.js';
import { ACTIVE_GAP_MAX, isActivity, KEPT_PIECE_ACTIVE_MS, KEPT_SNAPSHOT_MAX, PROBLEM_TAG, type PageProblem } from './messages.js';

export { KEPT_SNAPSHOT_MAX, PROBLEM_TAG };

/** Elements left out of the replay: a grey box of the same size stands in. */
export const REPLAY_BLOCK_SELECTOR = `agentic-ui-toolbar, [data-private], .data-private, [${DEFAULT_IGNORE_ATTRIBUTE}]`;

const BUSY_CHANGES_PER_SECOND = 300;
const BUSY_SECONDS = 5;
const BUSY_PAUSE_MS = 30_000;
/** No action from the tester for this long: stop recording until the next one. */
const IDLE_AFTER_MS = ACTIVE_GAP_MAX;
/** What counts as the tester acting, to start recording again after idle. */
const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'scroll', 'touchstart', 'input'] as const;

/** Why the kept recording isn't running on this page, or 'on'. */
export type KeptState = 'on' | 'idle' | 'hidden' | 'busy' | 'too-large' | 'off';


interface Sink {
  buffer: unknown[];
  send: (events: unknown[]) => Promise<unknown>;
  sending: Promise<unknown>;
  every: number;
  timer: ReturnType<typeof setInterval>;
}

let stopRecord: (() => void) | undefined;
let flow: Sink | null = null;
let kept: (Sink & {
  /** Start of the piece being recorded: the time of its snapshot. */
  piece: number;
  /** The piece a batch was last sent for: the next batch of another piece is its first. */
  sentPiece?: number;
  state: KeptState;
  report: (s: KeptState, stats: KeptStats) => void;
  problems: () => Promise<PageProblem[]>;
  problemSeq: number;
  /** Activity in the piece being recorded, and in the batch not sent yet (ms). */
  pieceActive: number;
  batchActive: number;
  /** The tester's last action, for the gap to the next. */
  lastAction: number;
  /** The tester's last input, from the page's own events: whether they're idle. */
  lastInput: number;
  /** A new snapshot is on its way. */
  checkingOut: boolean;
  resume?: ReturnType<typeof setTimeout>;
  changes: number;
  busySeconds: number;
  meter?: ReturnType<typeof setInterval>;
}) | null = null;

function flushSink(s: Sink): Promise<unknown> {
  if (!s.buffer.length) return s.sending;
  const batch = s.buffer;
  s.buffer = [];
  // In order: the service worker numbers batches as they arrive.
  s.sending = s.sending.then(() => s.send(batch)).catch(() => {});
  return s.sending;
}

function sink(send: Sink['send'], every: number, flush: () => unknown): Sink {
  return { buffer: [], send, sending: Promise.resolve(), every, timer: setInterval(flush, every) };
}

function emit(e: { type: number; timestamp: number; data: any }): void { // eslint-disable-line @typescript-eslint/no-explicit-any
  const t0 = performance.now();
  try { handle(e); } finally { stats.workMs += performance.now() - t0; }
}

/**
 * A click, focus or input on something the replay doesn't have: the extension's own toolbar
 * (its host, or inside its shadow root, which rrweb never maps). Not part of the page.
 */
function onToolbar(e: { type: number; data: any }): boolean { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (e.type !== 3 || (e.data?.source !== 2 && e.data?.source !== 5)) return false;
  const node = record.mirror.getNode(e.data.id) as Element | null;
  return !node || node.nodeName === 'AGENTIC-UI-TOOLBAR';
}

/** Whether this page's load has been marked: the first snapshot in a content script's life is the page loading. */
let pageMarked = false;

function handle(e: { type: number; timestamp: number; data: any }): void { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (onToolbar(e)) return;
  if (e.type === 4 && !pageMarked) {
    pageMarked = true;
    // Right after its Meta event, so the mark goes with this page's first snapshot.
    queueMicrotask(() => handle({ type: 5, timestamp: e.timestamp, data: { tag: PAGE_LOAD_TAG, payload: { href: String(e.data?.href ?? '') } } }));
  }
  if (flow) { flow.buffer.push(e); if (flow.buffer.length >= 300) void flushSink(flow); }
  if (!kept || kept.state !== 'on') return;
  if (e.type === 4) {
    // A new piece starts at each snapshot (its Meta event comes first).
    void flushKept();
    kept.piece = e.timestamp;
    kept.pieceActive = 0;
    kept.checkingOut = false;
  }
  if (isActivity(e)) {
    const gap = kept.lastAction ? Math.min(Math.max(0, e.timestamp - kept.lastAction), ACTIVE_GAP_MAX) : 0;
    kept.lastAction = e.timestamp;
    kept.pieceActive += gap;
    kept.batchActive += gap;
    // Enough activity for a piece: the next one starts with a snapshot of its own.
    if (kept.pieceActive >= KEPT_PIECE_ACTIVE_MS && !kept.checkingOut) {
      kept.checkingOut = true;
      setTimeout(() => { if (kept?.state === 'on' && stopRecord) timedSnapshot(() => record.takeFullSnapshot(true)); }, 0);
    }
  }
  // Serialized once, here, with stylesheets as references: the size the limit is about,
  // and the JSON the batch sends.
  if (e.type === 2) {
    const refs = new Set<string>();
    const json = packJson(e, sentCss, refs, freshCss);
    packed.set(e, { json, refs });
    snapshotBytes = json.length;
  }
  if (e.type === 2 && snapshotBytes! > KEPT_SNAPSHOT_MAX) {
    kept.buffer = [];
    stats.snapshot = { bytes: snapshotBytes!, ms: 0, at: Date.now() };
    pauseKept('too-large');
    return;
  } else if (e.type === 3 && e.data?.source === 0) {
    kept.changes += (e.data.adds?.length ?? 0) + (e.data.removes?.length ?? 0) + (e.data.attributes?.length ?? 0) + (e.data.texts?.length ?? 0);
  }
  kept.buffer.push(e);
}

/**
 * Firefox: a content script sees the page's DOM prototypes through wrappers that won't take
 * an assignment ("insertRule" is read-only), and rrweb replaces a few CSS methods to follow
 * changes to stylesheets. One failed assignment stops all its observers, clicks included. A
 * writable copy, on the content script's side only, lets rrweb go on; changes the page makes
 * through those methods are then caught by the next snapshot instead.
 */
declare const __FIREFOX__: boolean;

function patchableCss(): void {
  if (!__FIREFOX__) return;
  const names: Array<[string, string[]]> = [
    ['CSSStyleSheet', ['insertRule', 'deleteRule', 'addRule', 'removeRule', 'replace', 'replaceSync']],
    ['CSSStyleDeclaration', ['setProperty', 'removeProperty']],
    ['CSSGroupingRule', ['insertRule', 'deleteRule']], ['CSSMediaRule', ['insertRule', 'deleteRule']],
    ['CSSSupportsRule', ['insertRule', 'deleteRule']], ['CSSConditionRule', ['insertRule', 'deleteRule']],
  ];
  for (const [type, methods] of names) {
    const proto = (globalThis as unknown as Record<string, { prototype?: Record<string, unknown> } | undefined>)[type]?.prototype;
    if (!proto) continue;
    for (const m of methods) {
      if (!(m in proto)) continue;
      // Defined, not assigned: the content script's own copy, which then takes rrweb's wrapper.
      try { Object.defineProperty(proto, m, { value: proto[m], writable: true, configurable: true, enumerable: false }); } catch { /* rrweb skips what it can't */ }
    }
  }
}

function ensureSession(): boolean {
  if (stopRecord) return true;
  patchableCss();
  try {
    stopRecord = timedSnapshot(() => record({
      emit,
      maskAllInputs: true,
      blockSelector: REPLAY_BLOCK_SELECTOR,
      slimDOMOptions: true,
      // Fewer mouse and scroll events: enough to follow the tester, much smaller.
      sampling: { mousemove: 200, scroll: 300, input: 'last' },
      recordCanvas: false,
      collectFonts: false,
      inlineImages: false,
    })) ?? undefined;
  } catch {
    stopRecord = undefined;
  }
  if (stopRecord) addEventListener('pagehide', onHide);
  return !!stopRecord;
}

function endSessionIfIdle(): void {
  if (!stopRecord || flow || (kept && kept.state === 'on')) return;
  try { stopRecord(); } catch { /* the page may be going */ }
  stopRecord = undefined;
  removeEventListener('pagehide', onHide);
}

function onHide(): void {
  if (flow) void flushSink(flow);
  if (kept) void flushKept();
}

// ---- Flow ----

/** Starts recording for a flow; `send` delivers each batch. Does nothing when already recording one. */
export function startReplay(send: (events: unknown[]) => Promise<unknown>): void {
  if (flow) return;
  const already = !!stopRecord;
  flow = sink(send, 1000, () => { if (flow) void flushSink(flow); });
  if (!ensureSession()) { clearInterval(flow.timer); flow = null; return; }
  // The kept recording is running: the flow needs a snapshot of its own to start from.
  if (already) timedSnapshot(() => record.takeFullSnapshot());
}

/** Stops recording for the flow and sends the last events. */
export async function stopReplay(): Promise<void> {
  if (!flow) return;
  const f = flow;
  flow = null;
  clearInterval(f.timer);
  await flushSink(f);
  endSessionIfIdle();
}

// ---- Kept: the last minutes ----

/** `active`: ms of the tester's activity in these events. */
/**
 * A batch of kept events, packed (packing.ts): `json` is the events with large stylesheets
 * as references, `css` the hashes it refers to, `sheets` the text of those sent for the first
 * time from this page. `bytes`: the JSON and new sheets, before compression.
 */
export interface KeptBatch { piece: number; first?: boolean; json: string; css: string[]; sheets?: Record<string, string>; bytes: number; active: number; stats?: KeptStats }

/**
 * What the service worker answers: stylesheets it doesn't have, to send again; and
 * `snapshot` when it has no start for the piece (its kept minutes were cleared), so the
 * page takes a new snapshot to start one from.
 */
export interface KeptReply { missing?: string[]; snapshot?: boolean }

/** Stylesheets sent from this page (by hash), and those to send with the next batch. */
const sentCss = new Set<string>();
let freshCss: Record<string, string> = {};
/** Snapshots already serialized when their size was checked. */
const packed = new WeakMap<object, { json: string; refs: Set<string> }>();

/** What keeping this page costs, measured in the page: shown live at the bottom of the Replay tab. */
export interface KeptStats {
  /** The last full snapshot: its size (bytes of JSON), and how long taking it blocked the page (ms). */
  snapshot?: { bytes: number; ms: number; at: number };
  /** Full snapshots taken on this page so far. */
  snapshots: number;
  /** DOM nodes the recorder tracks (each has an ID in rrweb's mirror). */
  nodes: number;
  /** Time spent in the recorder's own code (handling events, measuring, serializing) over `windowMs`. */
  workMs: number;
  windowMs: number;
  /** The page's JavaScript heap in use, in bytes: the whole page, not only the recorder. */
  heap?: number;
}

const stats = { snapshot: undefined as KeptStats['snapshot'], snapshots: 0, workMs: 0, since: performance.now() };
/** Snapshot bytes seen in emit, waiting for the time the snapshot took. */
let snapshotBytes: number | null = null;

/** Takes a snapshot (or starts rrweb, which takes one), timing it. */
function timedSnapshot<T>(take: () => T): T {
  const t0 = performance.now();
  snapshotBytes = null;
  const r = take();
  const ms = performance.now() - t0;
  if (snapshotBytes !== null) {
    stats.snapshot = { bytes: snapshotBytes, ms: Math.round(ms * 10) / 10, at: Date.now() };
    stats.snapshots++;
  }
  snapshotBytes = null;
  return r;
}

function takeStats(): KeptStats {
  const now = performance.now();
  let nodes = 0;
  try { nodes = record.mirror.getIds().length; } catch { /* not recording */ }
  const heap = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
  const out: KeptStats = {
    ...(stats.snapshot ? { snapshot: stats.snapshot } : {}), snapshots: stats.snapshots, nodes,
    workMs: Math.round(stats.workMs * 10) / 10, windowMs: Math.round(now - stats.since), ...(heap ? { heap } : {}),
  };
  stats.workMs = 0;
  stats.since = now;
  return out;
}

function flushKept(): Promise<unknown> {
  const k = kept;
  if (!k || !k.buffer.length) return k?.sending ?? Promise.resolve();
  const batch = k.buffer;
  const piece = k.piece;
  const active = k.batchActive;
  k.buffer = [];
  k.batchActive = 0;
  const t0 = performance.now();
  const refs = new Set<string>();
  const parts = batch.map((e) => {
    const done = packed.get(e as object);
    if (done) { done.refs.forEach((r) => refs.add(r)); return done.json; }
    return packJson(e, sentCss, refs, freshCss);
  });
  const json = `[${parts.join(',')}]`;
  const sheets = freshCss;
  freshCss = {};
  stats.workMs += performance.now() - t0;
  const bytes = json.length + Object.values(sheets).reduce((n, c) => n + c.length, 0);
  const first = k.sentPiece !== piece;
  k.sentPiece = piece;
  const out: KeptBatch = { piece, ...(first ? { first } : {}), json, css: [...refs], ...(Object.keys(sheets).length ? { sheets } : {}), bytes, active, stats: takeStats() };
  k.sending = k.sending.then(() => k.send([out])).then((reply) => {
    // Sheets the service worker no longer has (dropped with old pieces): send them with the next snapshot.
    const { missing, snapshot } = (reply as KeptReply | undefined) ?? {};
    missing?.forEach((h) => sentCss.delete(h));
    // One snapshot for a clear: the batches already on their way get the same answer.
    if ((missing?.length || (snapshot && piece === kept?.piece && !kept.checkingOut)) && kept?.state === 'on' && stopRecord) {
      kept.checkingOut = true;
      timedSnapshot(() => record.takeFullSnapshot(true));
    }
  }).catch(() => {});
  return k.sending;
}

/** The page's problems since the last call, as custom events in the kept recording. */
/** Adds the page's new problems to the kept events; returns how many. */
async function keptProblems(): Promise<number> {
  const k = kept;
  // While idle too: an error that shows up after the tester stopped is often the bug.
  if (!k || (k.state !== 'on' && k.state !== 'idle')) return 0;
  const list = await k.problems().catch(() => [] as PageProblem[]);
  let added = 0;
  for (const p of list) {
    if (p.seq <= k.problemSeq) continue;
    k.problemSeq = p.seq;
    added++;
    k.buffer.push({ type: 5, timestamp: p.at, data: { tag: PROBLEM_TAG, payload: { kind: p.kind, message: p.message, ...(p.source ? { source: p.source } : {}), ...(p.request ? { request: p.request } : {}), page: p.page } } });
  }
  return added;
}

function setState(s: KeptState): void {
  if (!kept || kept.state === s) return;
  kept.state = s;
  kept.report(s, takeStats());
}

function runKept(): void {
  const k = kept;
  if (!k) return;
  if (document.visibilityState !== 'visible') { setState('hidden'); return; }
  const already = !!stopRecord;
  setState('on');
  k.changes = 0;
  k.busySeconds = 0;
  k.lastInput = Date.now();
  if (!ensureSession()) { setState('off'); return; }
  if (already) timedSnapshot(() => record.takeFullSnapshot());
  clearInterval(k.meter);
  k.meter = setInterval(() => {
    if (!kept || kept.state !== 'on') return;
    if (Date.now() - kept.lastInput > IDLE_AFTER_MS) { pauseKept('idle'); return; }
    kept.busySeconds = kept.changes > BUSY_CHANGES_PER_SECOND ? kept.busySeconds + 1 : 0;
    kept.changes = 0;
    if (kept.busySeconds >= BUSY_SECONDS) pauseKept('busy');
  }, 1000);
}

function pauseKept(why: Exclude<KeptState, 'on' | 'off'>): void {
  const k = kept;
  if (!k) return;
  clearInterval(k.meter);
  clearTimeout(k.resume);
  void flushKept();
  setState(why);
  endSessionIfIdle();
  if (why === 'busy') k.resume = setTimeout(() => { if (kept?.state === 'busy') runKept(); }, BUSY_PAUSE_MS);
}

/** The tester acted: note it, and start recording again after idle. */
function onInput(): void {
  if (!kept) return;
  kept.lastInput = Date.now();
  if (kept.state === 'idle') runKept();
}

function onVisibility(): void {
  if (!kept) return;
  if (document.visibilityState === 'visible') { if (kept.state === 'hidden') runKept(); } else if (kept.state === 'on') pauseKept('hidden');
}

/**
 * Keeps the last minutes of this page: `send` delivers batches every 2 seconds, `report`
 * says when it pauses and why, and `problems` reads the page's errors to keep with them.
 */
export function startKept(opts: { send: (batches: KeptBatch[]) => Promise<unknown>; report: (s: KeptState, stats: KeptStats) => void; problems: () => Promise<PageProblem[]> }): void {
  if (kept) return;
  kept = {
    // Send what's there without waiting on the page; its new problems follow as soon as they're read.
    ...sink(opts.send as Sink['send'], 2000, () => { void flushKept(); void keptProblems().then((n) => { if (n) void flushKept(); }); }),
    piece: Date.now(), state: 'off', report: opts.report, problems: opts.problems, problemSeq: 0, changes: 0, busySeconds: 0,
    pieceActive: 0, batchActive: 0, lastAction: 0, lastInput: Date.now(), checkingOut: false,
  };
  addEventListener('visibilitychange', onVisibility);
  for (const t of INPUT_EVENTS) addEventListener(t, onInput, { capture: true, passive: true });
  runKept();
}

/** The kept minutes were cleared: a new piece, from a new snapshot, so what's next can be replayed. */
export function restartKept(): void {
  if (!kept || kept.state !== 'on' || !stopRecord || kept.checkingOut) return;
  kept.checkingOut = true;
  timedSnapshot(() => record.takeFullSnapshot(true));
}

/** Stops keeping this page (the site setting was turned off). */
export async function stopKept(): Promise<void> {
  const k = kept;
  if (!k) return;
  clearInterval(k.timer);
  clearInterval(k.meter);
  clearTimeout(k.resume);
  removeEventListener('visibilitychange', onVisibility);
  for (const t of INPUT_EVENTS) removeEventListener(t, onInput, { capture: true });
  await flushKept();
  kept = null;
  endSessionIfIdle();
}

export const replayRecording = () => !!flow;

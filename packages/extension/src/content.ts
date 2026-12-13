// The content script (isolated world): mounts the core toolbar in a closed shadow
// root, stands in for the main-world adapters, runs page connectors (the clipboard),
// and relays the others to the service worker.

import { remoteAdapters, WindowChannel, type Annotation, type BuildInfo, type Handler, type HandlerResult } from '@agentic-ui/core';
import { connector, type Connector, type PageContext } from './connectors/index.js';
import { init, MARKER_ATTRIBUTE, type EnrichContext, type FlowHost, type FlowRecording, type ImproveSettings, type NoteField, type NoteFieldValues, type ToolbarController, type ToolbarStorage } from '@agentic-ui/toolbar';
import type { ImproveDraft } from '@agentic-ui/core';
import { collectDetails } from './details.js';
import type { FlowCounts, FlowEvent, TeamAction, TeamActionResult, TeamNote, TeamStatusList } from '@agentic-ui/core';
import type { FlowFileReply, FlowSession, PageProblem } from './flow/messages.js';
import type { FlowRecord } from './flow/store.js';
import { restartKept, startKept, stopKept, startReplay, stopReplay } from './flow/recorder.js';

declare const __FIREFOX__: boolean;
import {
  ADAPTERS, agentName, agentPhrase, annotationsKey, detailSettings, mapUrl, migrateSite, originOf, send, sendBatch, siteKey, siteSettings, TOOLBAR_SETTINGS_KEY,
  type CaptureReply, type CaptureRequest, type HelloReply, type SiteSettings,
} from './shared.js';
import { tourHost } from './tours.js';

interface G { __agenticUIExt?: true }
const g = globalThis as G;

let toolbar: ToolbarController | null = null;
let channel: WindowChannel | null = null;
let mounting = false;
/** The icon was clicked while the toolbar was mounting. */
let activateWhenMounted = false;
let warnedCapture = false;

// ---- Storage ----

const areaFor = (key: string) => (key === TOOLBAR_SETTINGS_KEY ? chrome.storage.sync : chrome.storage.local);
const areaName = (key: string) => (key === TOOLBAR_SETTINGS_KEY ? 'sync' : 'local');

/**
 * chrome.storage behind the toolbar's storage interface. Change events for our
 * own writes are skipped, so a late event never rolls back a newer in-memory state.
 */
export function chromeStorage(): ToolbarStorage {
  const written = new Map<string, string[]>();
  return {
    get: async (key) => (await areaFor(key).get(key))[key],
    set: async (key, value) => {
      const json = JSON.stringify(value);
      written.set(key, [...(written.get(key) ?? []), json].slice(-20));
      await areaFor(key).set({ [key]: value });
    },
    watch: (key, cb) => {
      const fn = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
        if (area !== areaName(key) || !(key in changes)) return;
        const value = changes[key]!.newValue;
        const mine = written.get(key) ?? [];
        const i = mine.indexOf(JSON.stringify(value));
        if (i >= 0) { written.set(key, mine.slice(i + 1)); return; }
        cb(value);
      };
      chrome.storage.onChanged.addListener(fn);
      return () => chrome.storage.onChanged.removeListener(fn);
    },
  };
}

/**
 * A site's notes together with those of the sites linked to it, in this browser: a note made on
 * staging shows on localhost, and the other way round. Each note is saved back under the site it
 * was made on; a new note under this site. Other keys pass through.
 */
export function linkedNotes(base: ToolbarStorage, origin: string, others: readonly string[], bases: Record<string, string> = {}): ToolbarStorage {
  if (!others.length) return base;
  const own = annotationsKey(origin);
  const keys = [own, ...others.map(annotationsKey)];
  const siteOf = new Map(others.map((o) => [annotationsKey(o), o]));
  const lists = new Map<string, Annotation[]>();
  /** Note ID → the key it's stored under. */
  const home = new Map<string, string>();
  /** Linked notes' real page address, by ID: shown at this site's path for the same page, saved back as made. */
  const real = new Map<string, string>();
  const take = (k: string, v: unknown) => {
    const list = Array.isArray(v) ? (v as Annotation[]) : [];
    lists.set(k, list);
    for (const a of list) if (typeof a?.id === 'string') home.set(a.id, k);
  };
  /** A linked site's note at this site's path, keeping its own origin (so it reads as linked). */
  const shown = (k: string, a: Annotation): Annotation => {
    const o = siteOf.get(k);
    if (!o || !a?.page?.url) return a;
    real.set(a.id, a.page.url);
    return { ...a, page: { ...a.page, url: mapUrl(a.page.url, bases[o] ?? '', o, bases[origin] ?? '') } };
  };
  const merged = () => keys.flatMap((k) => (lists.get(k) ?? []).map((a) => shown(k, a)));
  /** As stored: a linked note gets its real address back. */
  const stored = (k: string, a: Annotation): Annotation => {
    const url = siteOf.has(k) ? real.get(a.id) : undefined;
    return url ? { ...a, page: { ...a.page, url } } : a;
  };
  return {
    get: async (key) => {
      if (key !== own) return base.get(key);
      const got = await Promise.all(keys.map((k) => base.get(k)));
      keys.forEach((k, i) => take(k, got[i]));
      return merged();
    },
    set: async (key, value) => {
      if (key !== own) return base.set(key, value);
      const next = new Map(keys.map((k) => [k, [] as Annotation[]]));
      for (const a of (Array.isArray(value) ? value : []) as Annotation[]) { const k = home.get(a.id) ?? own; next.get(k)!.push(stored(k, a)); }
      const changed = keys.filter((k) => JSON.stringify(next.get(k)) !== JSON.stringify(lists.get(k) ?? []));
      for (const k of changed) take(k, next.get(k));
      await Promise.all(changed.map((k) => base.set(k, next.get(k))));
    },
    watch: (key, cb) => {
      if (key !== own || !base.watch) return base.watch?.(key, cb) ?? (() => {});
      const offs = keys.map((k) => base.watch!(k, (v) => { take(k, v); cb(merged()); }));
      return () => offs.forEach((off) => off());
    },
  };
}

// ---- Connectors ----

function pageContext(c: Connector, origin: string): PageContext {
  // One check per popover opening, shared by the fields that ask.
  let checking: Promise<boolean> | null = null;
  return {
    origin,
    call: (action, args) => send({ type: 'connector-action', connector: c.name, action, origin, ...(args ? { args } : {}) }),
    available() {
      checking ??= send<boolean>({ type: 'available', handler: c.name, origin }).catch(() => false);
      const p = checking;
      setTimeout(() => { if (checking === p) checking = null; }, 2000);
      return p;
    },
  };
}

/** A connector that sends from the service worker, relayed over a port. */
function remoteHandler(c: Connector, ctx: PageContext): Handler {
  const h: Handler = {
    name: c.name,
    label: c.label,
    schemaVersions: [1],
    twoWay: c.twoWay,
    ...(c.files ? { files: true } : {}),
    available: () => ctx.available(),
    async send(batch, sendCtx) {
      const res = await sendBatch(c.name, ctx.origin, batch, (r) => sendCtx.onResult?.(r));
      // Settings problems (missing field, expired token) open the connector's settings.
      if (res.fix === 'settings') void send({ type: 'open-options', section: `handler-${c.name}` }).catch(() => {});
      return res;
    },
    ...(c.unfile ? { unfile: (batch) => ctx.call<HandlerResult>(c.unfile!.action, { ids: batch.map((a) => a.id) }), ...(c.unfile.closes ? { unfileCloses: true } : {}) } : {}),
    ...(c.refile ? { refile: (batch, _ctx, was) => ctx.call<HandlerResult>(c.refile!.action, { notes: batch, was: was ?? {} }) } : {}),
    ...(c.reshoot ? { reshoot: (a) => ctx.call<HandlerResult>(c.reshoot!.action, { note: a }) } : {}),
  };
  return c.page ? c.page(h, ctx) : h;
}

/**
 * The connector with its page context. The coding agent's is named after the agent the
 * site's bridge talks to ("Send to Codex"), asked of the bridge now with a short wait.
 */
async function named(c: Connector, origin: string): Promise<{ c: Connector; ctx: PageContext }> {
  const ctx = pageContext(c, origin);
  if (c.name !== 'mcp') return { c, ctx };
  const quick = new Promise<null>((r) => setTimeout(() => r(null), 1500));
  const agent = (await Promise.race([ctx.call<string>('agent-name').catch(() => null), quick])) ?? (await agentName(origin));
  return { c: { ...c, label: `Send to ${agentPhrase(agent).replace(/^your /, '')}`, title: agent }, ctx };
}

const sendNowField = (c: Connector) => `${c.name}-send-now`;
const sendNowPref = (c: Connector) => `pref:${c.name}-send-now`;

/**
 * The connectors' note fields, plus "Send to X now" for those that offer it: shown on
 * new notes while the connector is set up, it sends the note on save and is remembered.
 */
async function noteOptions(connectors: Array<{ c: Connector; ctx: PageContext }>) {
  const fields: NoteField[] = [];
  const offers = connectors.filter(({ c }) => c.sendNow);
  const stored = await chrome.storage.local.get(offers.map(({ c }) => sendNowPref(c)));
  const prefs = new Map(offers.map(({ c }) => [c.name, (stored[sendNowPref(c)] as boolean | undefined) ?? false]));
  for (const { c, ctx } of connectors) {
    // Hidden while the connector is switched off on the toolbar.
    fields.push(...(c.noteFields?.(ctx) ?? []).map((f) => ({ handler: c.name, ...f })));
    if (c.sendNow) {
      // Only on new notes: saving an edit to a draft shouldn't send it.
      fields.push({ id: sendNowField(c), label: `${c.label} now`, kind: 'checkbox', newOnly: true, handler: c.name, visible: () => ctx.available(), initial: () => prefs.get(c.name)! });
    }
  }
  const afterSave = (a: Annotation, values: NoteFieldValues, tb: ToolbarController) => {
    for (const { c } of offers) {
      const id = sendNowField(c);
      if (!(id in values)) continue;
      const on = values[id] === true;
      if (on !== prefs.get(c.name)) { prefs.set(c.name, on); void chrome.storage.local.set({ [sendNowPref(c)]: on }); }
      if (on) void tb.send(c.name, [a.id]);
    }
  };
  return fields.length ? { noteFields: fields, afterSave } : {};
}

// ---- Capture ----

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

const MASKED = 'input:not([type=button]):not([type=submit]):not([type=reset]):not([type=hidden]):not([type=image]), textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';

/** Every visible form field in the viewport, painted over in the screenshot. */
export function formFieldRects(doc: Document = document): CaptureRequest['masks'] {
  const out: CaptureRequest['masks'] = [];
  for (const el of doc.querySelectorAll(MASKED)) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || r.bottom < 0 || r.right < 0 || r.top > innerHeight || r.left > innerWidth) continue;
    out.push({ x: r.x, y: r.y, width: r.width, height: r.height });
    if (out.length >= 500) break;
  }
  return out;
}

async function buildInfo(site: SiteSettings): Promise<BuildInfo | undefined> {
  const build: BuildInfo = {};
  if (site.env) build.env = site.env;
  const src = site.build;
  let commit: string | null | undefined;
  try {
    if (src?.kind === 'meta' && src.value) {
      commit = document.querySelector<HTMLMetaElement>(`meta[name="${CSS.escape(src.value)}"]`)?.content;
    } else if (src?.kind === 'global' && src.value && channel) {
      commit = await channel.request<string | null>('global', src.value, 1000);
    } else if (src?.kind === 'url' && src.value) {
      const url = new URL(src.value, location.origin);
      if (url.origin === location.origin) {
        const text = await (await fetch(url, { credentials: 'same-origin', signal: AbortSignal.timeout(2000) })).text();
        if (src.field) {
          let v: unknown = JSON.parse(text);
          for (const part of src.field.split('.')) v = (v as Record<string, unknown> | null)?.[part];
          commit = typeof v === 'string' || typeof v === 'number' ? String(v) : null;
        } else {
          commit = text.trim();
        }
      }
    }
  } catch {
    commit = null;
  }
  if (commit) build.commit = commit.trim().slice(0, 80);
  return build.env || build.commit ? build : undefined;
}

function enrichWith(hello: HelloReply) {
  return async (a: Annotation, ctx: EnrichContext): Promise<Annotation> => {
    const next: Annotation = { ...a };
    const build = await buildInfo(hello.site);
    if (build) next.build = build;
    // The extra details the user chose in settings; read fresh so changes apply without a reload.
    const [settings, site] = await Promise.all([detailSettings(), siteSettings(hello.origin)]);
    const details = await collectDetails({ settings, site, element: ctx.anchor, channel }).catch(() => undefined);
    if (details) next.details = details;
    if (hello.site.screenshots === false) return next;

    // The outline: the selected words for a text note, the dragged area, else the element; one
    // per element for a note on several. Scroll it into view first when it's partly off screen.
    const el = ctx.anchor?.isConnected ? ctx.anchor : null;
    type Box = { x: number; y: number; width: number; height: number; n?: number };
    const measure = (): Box[] => {
      const many = ctx.regions?.() ?? [];
      if (many.length > 1) return many;
      const one = ctx.region?.() ?? el?.getBoundingClientRect() ?? (a.target.kind === 'area' ? a.target.rect : null);
      return one ? [one] : [];
    };
    const union = (rs: Box[]): Box | null => {
      if (!rs.length) return null;
      const x = Math.min(...rs.map((r) => r.x)), y = Math.min(...rs.map((r) => r.y));
      return { x, y, width: Math.max(...rs.map((r) => r.x + r.width)) - x, height: Math.max(...rs.map((r) => r.y + r.height)) - y };
    };
    const offScreen = (r: Box) => r.y < 0 || r.y + r.height > innerHeight || r.x < 0 || r.x + r.width > innerWidth;
    let rects = measure();
    let all = union(rects);
    if (el && all && offScreen(all)) {
      if (rects.length > 1 && all.height < innerHeight && all.width <= innerWidth) {
        // They fit together: center the group, not just the first element.
        scrollBy({ left: all.x < 0 || all.x + all.width > innerWidth ? all.x + all.width / 2 - innerWidth / 2 : 0, top: all.y + all.height / 2 - innerHeight / 2, behavior: 'instant' });
        await nextFrame();
        rects = measure();
        all = union(rects);
      }
      // A single element, a group too big for the window, or a group scrolled inside a container.
      if (all && offScreen(all) && (rects.length > 1 || all.height < innerHeight)) {
        el.scrollIntoView({ block: rects.length > 1 ? 'start' : 'center', inline: 'nearest' });
        await nextFrame();
        await nextFrame();
        rects = measure();
        all = union(rects);
      }
    }
    // Several elements: outline the ones in the window, each with its number.
    const outlines = rects.length > 1
      ? rects.map((r, i) => ({ x: r.x, y: r.y, width: r.width, height: r.height, n: r.n ?? i + 1 }))
        .filter((r) => r.x + r.width > 0 && r.y + r.height > 0 && r.x < innerWidth && r.y < innerHeight)
      : undefined;
    const r = outlines ? union(outlines) : all;
    const req: CaptureRequest = {
      outline: r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null,
      ...(outlines?.length ? { outlines } : {}),
      masks: formFieldRects(),
      viewport: { width: innerWidth, height: innerHeight },
      label: a.comment,
      color: ctx.color,
    };
    const restore = await ctx.hideUi();
    let reply: CaptureReply;
    try {
      reply = await send<CaptureReply>({ type: 'capture', req });
    } catch (err) {
      reply = { ok: false, reason: 'error', message: String(err) };
    } finally {
      restore();
    }
    if (reply.ok) {
      next.screenshot = reply.screenshot;
    } else if (!warnedCapture) {
      warnedCapture = true;
      const how = hello.shortcut ? `click the extension icon or press ${hello.shortcut}` : 'click the extension icon';
      const message = reply.reason === 'no-permission'
        ? `Saved without a screenshot. To capture screenshots on this page, ${how} once.`
        : `Saved without a screenshot: ${reply.message}`;
      setTimeout(() => toolbar?.notify(message, true), 50);
    }
    return next;
  };
}

// ---- Flow ----

/**
 * While a flow is recorded: once a second, the page's new problems (main.ts) go to the
 * service worker, which keeps the log; the counts it answers update the toolbar.
 */
let problemTimer: ReturnType<typeof setInterval> | undefined;
let problemSeq = 0;
let polling: Promise<void> = Promise.resolve();

function pollProblems(): Promise<void> {
  polling = polling.then(async () => {
    const problems = channel ? await channel.request<PageProblem[]>('problems', problemSeq, 1000).catch(() => []) : [];
    if (problems.length) problemSeq = Math.max(problemSeq, ...problems.map((p) => p.seq));
    const counts = await send<FlowCounts | null>({ type: 'flow-problems', problems }).catch(() => null);
    if (counts) toolbar?.setFlowCounts(counts);
  });
  return polling;
}

function watchProblems(on: boolean): void {
  clearInterval(problemTimer);
  problemTimer = on ? setInterval(() => void pollProblems(), 1000) : undefined;
}

function recordReplay(): void {
  startReplay((events) => send({ type: 'flow-replay', events }));
}

/** Stops following the site's "Keep the last 3 minutes" switch. */
let keepWatch: (() => void) | null = null;

/**
 * Keep the last 3 minutes: on sites that ask for it, with screenshots on, while the toolbar is
 * on the page. Follows the site's switch from then on, so turning it on (or off) in the
 * settings takes effect on pages already open.
 */
function keepLastMinutes(hello: HelloReply): void {
  keepWatch?.();
  const key = siteKey(hello.origin);
  const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    if (area !== 'sync' || !(key in changes)) return;
    const site = migrateSite((changes[key]!.newValue as SiteSettings | undefined) ?? {});
    if (site.keepReplay && site.screenshots !== false) startKeeping();
    else void stopKept();
  };
  chrome.storage.onChanged.addListener(onChanged);
  keepWatch = () => chrome.storage.onChanged.removeListener(onChanged);
  if (hello.site.keepReplay && hello.site.screenshots !== false) startKeeping();
}

function startKeeping(): void {
  startKept({
    send: (batches) => send({ type: 'kept', batches, page: { url: location.href, title: document.title } }),
    report: (state, stats) => void send({ type: 'kept-state', state, stats }).catch(() => {}),
    // The page's problems since it loaded; the recorder keeps the new ones.
    problems: () => (channel ? channel.request<PageProblem[]>('problems', 0, 1000) : Promise.resolve([])),
  });
}

/** Recording runs in the service worker; sending goes to each of the site's connectors that files flows (Jira, Azure DevOps, Claude Code). */
function flowHost(hello: HelloReply, connectors: Array<{ c: Connector; ctx: PageContext }>): FlowHost {
  const targets = connectors.filter(({ c }) => c.flow);
  // Problems from before the recording started aren't part of it.
  const skipEarlier = async () => {
    const earlier = channel ? await channel.request<PageProblem[]>('problems', problemSeq, 1000).catch(() => []) : [];
    problemSeq = Math.max(problemSeq, ...earlier.map((p) => p.seq));
  };
  const replayAllowed = hello.site.screenshots !== false;
  // Already recording (this page loaded during the flow): everything since the page script arrived counts.
  if (hello.flow) watchProblems(true);
  // A new page in a flow with a replay: it starts again with a full snapshot of this page.
  if (hello.flow?.replay && replayAllowed) recordReplay();
  return {
    start: async (opts) => {
      await skipEarlier();
      const run = await send<FlowSession>({
        type: 'flow-start',
        viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
        page: { url: location.href, title: document.title },
        // Firefox can't capture the tab: its flows are the replay alone.
        ...((opts?.replay || __FIREFOX__) && replayAllowed ? { replay: true } : {}),
      });
      watchProblems(true);
      if (run.replay) recordReplay();
      return run;
    },
    stop: async () => {
      // The last second's problems and DOM changes belong to the recording.
      watchProblems(false);
      await Promise.all([pollProblems(), stopReplay()]);
      return send<FlowRecord>({ type: 'flow-stop' });
    },
    // Video + replay: offered where screenshots are on, since a replay holds the page's text.
    // Firefox records the replay alone, so only where screenshots are on, and with no choice.
    ...(__FIREFOX__ ? { replayOnly: true, ...(replayAllowed ? {} : { record: false }) } : replayAllowed ? { replay: { on: hello.site.flowReplay === true } } : {}),
    events: () => send<FlowEvent[]>({ type: 'flow-events' }),
    // Fails when the extension was reloaded or updated since this page loaded: say so, not nothing.
    watch: (rec) => void send({ type: 'flow-open', id: rec.id }).catch((err: unknown) => {
      toolbar?.notify(chrome.runtime?.id ? `The replay didn't open: ${err instanceof Error ? err.message : String(err)}` : 'The extension was reloaded since this page opened. Reload the page to use the toolbar again.');
    }),
    discard: async (rec) => { await send({ type: 'flow-delete', id: rec.id }); },
    discardAll: () => send<number>({ type: 'flow-delete-unsent' }),
    ...(targets.length ? {
      send: targets.map((target) => ({
        label: target.c.label,
        available: () => target.ctx.available(),
        run: async (rec: FlowRecording, form: { title: string; description: string }) => {
          // The notes added while recording are its steps.
          const steps = (toolbar?.annotations ?? []).filter((a) => a.flow?.id === rec.id).map((a) => a.id);
          const r = await target.ctx.call<FlowFileReply>(target.c.flow!.action, { id: rec.id, ...form, steps });
          if (!r.ok) {
            if (r.fix === 'settings') void send({ type: 'open-options', section: `handler-${target.c.name}` }).catch(() => {});
            throw new Error(r.message);
          }
          return r;
        },
        setup: () => void send({ type: 'open-options', section: `handler-${target.c.name}` }).catch(() => {}),
      })),
    } : {}),
    ...(hello.flow ? { running: hello.flow } : {}),
  };
}

// ---- Mounting ----

async function mount(): Promise<void> {
  if (toolbar || mounting) return;
  // The npm toolbar is already on the page: step aside so there is only one.
  if (document.documentElement.hasAttribute(MARKER_ATTRIBUTE)) {
    void send({ type: 'npm-toolbar' }).catch(() => {});
    return;
  }
  mounting = true;
  try {
    const hello = await send<HelloReply | { mount: false }>({ type: 'hello' });
    if (!('nonce' in hello)) return;
    channel?.close();
    channel = new WindowChannel(hello.nonce, 'isolated');
    const ch = channel;
    ch.handle('frames', (frames) => send({ type: 'frames', origin: hello.origin, frames: frames as unknown[] }).catch(() => (frames as unknown[]).map(() => null)));
    const connectors = await Promise.all(hello.handlers.flatMap((x) => {
      const c = connector(x.name);
      return c ? [named(c, hello.origin)] : [];
    }));
    // Trackers that list the team's notes here, with or without a send button on this site.
    const team = await Promise.all(hello.team.flatMap((name) => {
      const c = connector(name);
      const mine = connectors.find((x) => x.c.name === name);
      return mine ? [Promise.resolve(mine)] : c ? [named(c, hello.origin)] : [];
    }));
    const handlers: Handler[] = connectors.map(({ c, ctx }) => (c.runs === 'page' ? c.create!(hello.origin) : remoteHandler(c, ctx)));

    toolbar = init({
      adapters: remoteAdapters(ch, ADAPTERS),
      handlers,
      project: hello.origin,
      // Notes made on a linked site (staging, for localhost) in this browser show here too.
      storage: linkedNotes(chromeStorage(), hello.origin, hello.linked ?? [], hello.bases ?? {}),
      linkedOrigins: hello.linked ?? [],
      settingsKey: TOOLBAR_SETTINGS_KEY,
      // Closed, so page scripts can't read comments or press Send. Tests need to reach in.
      shadowMode: hello.test ? 'open' : 'closed',
      marker: false,
      ...(hello.site.env ? { badge: hello.site.env } : {}),
      enrich: enrichWith(hello),
      // The Notes button opens the side panel on this site's notes; the toolbar's own list if Chrome won't.
      // Firefox can't open its sidebar from a click on the page: Notes shows the toolbar's own list there.
      ...(__FIREFOX__ ? {} : { openNotes: () => send<boolean>({ type: 'open-sidepanel', origin: hello.origin, tab: 'notes' }).catch(() => false) }),
      ...(await noteOptions(connectors)),
      // Chrome records the tab's video (and a replay if asked); Firefox, which can't capture a tab, the replay alone.
      flow: flowHost(hello, connectors),
      teamAction: (t, action, opts) => teamAction(team, t, action, opts),
      teamStatuses: (t) => teamStatuses(team, t),
      teamSetStatus: (t, to) => teamSetStatus(team, t, to),
      // Ticket fields and Improve: the rules and the model live in the service worker.
      improve: {
        settings: () => send<ImproveSettings | null>({ type: 'improve-settings', origin: hello.origin }),
        run: (note, ctx) => send<ImproveDraft>({ type: 'improve', origin: hello.origin, note, flowSteps: ctx.flowSteps, ...(ctx.clarified ? { clarified: ctx.clarified } : {}) }),
        setup: () => void send({ type: 'open-options', section: 'connect-ai' }).catch(() => {}),
      },
      // First-run tours of the bar and the note card, remembered for every site.
      tours: tourHost,
      // Closing stops the toolbar coming back on this tab's next pages; the icon brings it back.
      onClose: () => { unmount(); void send({ type: 'toolbar-closed' }).catch(() => {}); },
      links: [
        ...(hello.noDestination ? [{ label: 'Pick where this site\'s notes go', onClick: () => void send({ type: 'open-options', origin: hello.origin, section: `sites/${encodeURIComponent(hello.origin)}/destination` }) }] : []),
        { label: 'All notes, across pages', onClick: () => void send<boolean>({ type: 'open-sidepanel' }).then((ok) => { if (!ok) toolbar?.notify('Right-click the extension icon and choose "Show notes".'); }) },
        { label: 'Extension settings', onClick: () => void send({ type: 'open-options', origin: hello.origin }) },
      ],
    });
    watchTeamNotes(team, hello.origin, hello.bases ?? {});
    // Opened from the side panel's Team tab: show that note's card.
    if (hello.openTeam) toolbar.openTeamNote(hello.openTeam, { send: !!hello.openTeamSend });
    // Opened from the side panel's "Show on page": scroll to the note and open its card.
    if (hello.openNote) toolbar.openNote(hello.openNote);
    // Annotate right away after a click; a page that loads pins on its own just shows them.
    if (hello.annotate || activateWhenMounted) toolbar.setAnnotating(true);
    // A flow recorded earlier and not sent yet: ask for it again rather than lose it.
    if (hello.madeFlow) toolbar.flowStopped(hello.madeFlow, 'A replay of the last minutes, with no video. Add a title and send it.');
    else if (hello.unsentFlow) toolbar.flowStopped(hello.unsentFlow, 'You recorded this flow earlier. Send it or discard it.', { waiting: (hello.unsentCount ?? 1) - 1 });
    keepLastMinutes(hello);
    watchForNpmToolbar();
  } finally {
    mounting = false;
    activateWhenMounted = false;
  }
}

/**
 * Picks, releases or moves on a teammate's note in its tracker, then reloads the team's notes so
 * every pin is current.
 */
async function teamAction(connectors: Array<{ c: Connector; ctx: PageContext }>, t: TeamNote, action: TeamAction, opts: { reason?: string; screenshot?: string } = {}): Promise<TeamActionResult> {
  const found = connectors.find(({ c }) => c.name === t.source && c.team);
  if (!found) return { ok: false, message: `This site doesn't send to ${t.source ?? 'that tracker'} any more, so ${t.key} can't be changed here.` };
  const name = found.c.team![action];
  if (!name) return { ok: false, message: `${found.c.title} can't do that for ${t.key} yet.` };
  // Filed from a linked site (e.g. staging): the tracker uses that site's settings.
  const r = await found.ctx.call<TeamActionResult>(name, { key: t.key, ...(t.from ? { from: t.from } : {}), ...(opts.reason !== undefined ? { reason: opts.reason } : {}), ...(opts.screenshot ? { screenshot: opts.screenshot } : {}) });
  await reloadTeamNotes?.(true);
  return r;
}

/** The connector a team note came from, when it can change the ticket's status. */
function statusConnector(connectors: Array<{ c: Connector; ctx: PageContext }>, t: TeamNote) {
  return connectors.find(({ c }) => c.name === t.source && c.team?.statuses && c.team.status);
}

/** The statuses a ticket can move to, for the note menu. */
async function teamStatuses(connectors: Array<{ c: Connector; ctx: PageContext }>, t: TeamNote): Promise<TeamStatusList> {
  const found = statusConnector(connectors, t);
  if (!found) return { ok: false, message: `${t.key}'s status can't be changed from here.` };
  return found.ctx.call<TeamStatusList>(found.c.team!.statuses!, { key: t.key, ...(t.from ? { from: t.from } : {}) });
}

/** Moves a ticket to a status from `teamStatuses`, then reloads the team's pins. */
async function teamSetStatus(connectors: Array<{ c: Connector; ctx: PageContext }>, t: TeamNote, to: string): Promise<TeamActionResult> {
  const found = statusConnector(connectors, t);
  if (!found) return { ok: false, message: `${t.key}'s status can't be changed from here.` };
  const r = await found.ctx.call<TeamActionResult>(found.c.team!.status!, { key: t.key, to, ...(t.from ? { from: t.from } : {}) });
  await reloadTeamNotes?.(true);
  return r;
}

/**
 * Teammates' notes from connectors that have them (Jira issues, Azure DevOps work items filed
 * from this site or a site it shows notes from): now, when the tab comes back into view, and
 * every two minutes while it's visible. Notes filed on another site (staging) are shown on the
 * same path here, and keep that site in `from` for Pick and Release.
 */
function watchTeamNotes(connectors: Array<{ c: Connector; ctx: PageContext }>, origin: string, bases: Record<string, string>): void {
  const sources = connectors.filter(({ c }) => c.teamNotes);
  if (!sources.length) return;
  let last = 0;
  const load = async (force = false) => {
    if (!force && (document.visibilityState !== 'visible' || Date.now() - last < 20_000)) return;
    last = Date.now();
    // Each worker returns nothing when it isn't set up, so no availability check first: a tracker set up only for the linked site still counts.
    const lists = await Promise.all(sources.map(({ c, ctx }) => c.teamNotes!(ctx).catch(() => [] as TeamNote[])));
    toolbar?.setTeamNotes(lists.flat().map((t) => {
      const from = originOf(t.annotation.page.url);
      return from && from !== origin ? { ...t, from, annotation: { ...t.annotation, page: { ...t.annotation.page, url: mapUrl(t.annotation.page.url, bases[from] ?? '', origin, bases[origin] ?? '') } } } : t;
    }));
  };
  reloadTeamNotes = load;
  void load();
  const timer = setInterval(() => void load(), 120_000);
  const onVisible = () => void load();
  document.addEventListener('visibilitychange', onVisible);
  teamCleanup = () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
}
let teamCleanup: (() => void) | null = null;
/** Loads the team's notes now, e.g. after a pick. */
let reloadTeamNotes: ((force?: boolean) => Promise<void>) | null = null;

function unmount(): void {
  toolbar?.destroy();
  toolbar = null;
  teamCleanup?.();
  teamCleanup = null;
  channel?.close();
  channel = null;
}

/** If the app's own npm toolbar loads later (hot reload, lazy import), remove ours. */
function watchForNpmToolbar(): void {
  const observer = new MutationObserver(() => {
    if (!document.documentElement.hasAttribute(MARKER_ATTRIBUTE) || !toolbar) return;
    toolbar.destroy();
    toolbar = null;
    teamCleanup?.();
    channel?.close();
    channel = null;
    observer.disconnect();
    void send({ type: 'npm-toolbar' }).catch(() => {});
  });
  observer.observe(document.documentElement, { attributes: true, attributeFilter: [MARKER_ATTRIBUTE] });
}

if (!g.__agenticUIExt) {
  g.__agenticUIExt = true;
  chrome.runtime.onMessage.addListener((msg: { type: string }, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (msg.type === 'ping') { sendResponse('pong'); return false; }
    if (msg.type === 'has-toolbar') { sendResponse(!!toolbar); return false; }
    // Where this page is, for the side panel (Firefox may hide the tab's URL from it).
    if (msg.type === 'origin') { sendResponse(location.origin); return false; }
    if (msg.type === 'kept-restart') { restartKept(); return false; }
    if (msg.type === 'flow-made') {
      // A replay made in the side panel from the last minutes: the same form as a recorded flow.
      const flow = (msg as unknown as { flow: FlowRecord }).flow;
      if (!toolbar) { sendResponse('absent'); return false; }
      toolbar.flowStopped(flow, 'A replay of the last minutes, with no video. Add a title and send it.');
      sendResponse('shown');
      return false;
    }
    if (msg.type === 'mount-flow') {
      // A replay made in the side panel while the toolbar was hidden: mount it, showing the replay.
      if (toolbar || mounting) { sendResponse('absent'); return false; }
      void mount().then(() => sendResponse(toolbar ? 'shown' : 'absent'), () => sendResponse('absent'));
      return true;
    }
    if (msg.type === 'flow-ended') {
      const flow = (msg as unknown as { flow: FlowRecord }).flow;
      watchProblems(false);
      void stopReplay();
      if (!toolbar) { sendResponse('absent'); return false; }
      toolbar.flowStopped(flow, flow.endedBy === 'limit' ? 'The recording stopped at the 5-minute limit.' : 'The recording stopped on its own.');
      sendResponse('shown');
      return false;
    }
    if (msg.type === 'open-team-note') {
      if (!toolbar) { sendResponse('absent'); return false; }
      const { key, send, note } = msg as unknown as { key: string; send?: boolean; note?: string };
      if (note) { toolbar.openNote(note); sendResponse('shown'); return false; }
      toolbar.openTeamNote(key, { send: !!send });
      // Its state may have changed since the last load (picked, released).
      void reloadTeamNotes?.(true);
      sendResponse('shown');
      return false;
    }
    if (msg.type === 'activate') {
      if (toolbar) { toolbar.setAnnotating(!toolbar.isAnnotating()); sendResponse('toggled'); }
      else {
        // Mounting already (the toolbar coming back after a page load): annotate once it's up.
        if (mounting) activateWhenMounted = true;
        void mount();
        sendResponse('mounting');
      }
      return false;
    }
    return false;
  });
  void mount().catch((err: unknown) => console.warn('[agentic-ui]', err));
}

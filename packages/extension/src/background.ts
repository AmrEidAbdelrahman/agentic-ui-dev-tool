// The service worker: injects the toolbar, captures screenshots, runs network
// connectors (see connectors/) and their actions. Chrome stops it
// when idle, so every piece of state lives in chrome.storage, never in memory.

import { sanitizeUrl, toMarkdown, validateConfig, type Annotation, type Handler, type HandlerResult, type TeamNote } from '@agentic-ui/core';
import { mcp } from '@agentic-ui/handler-mcp';
import { connectedDestinations, connector, info, siteConnectors, siteDestination, teamConnectors, type ActionContext, type Connector, type ConnectorWorker } from './connectors/index.js';
import { worker } from './connectors/worker.js';
import { watchAsks } from './ask-notify.js';
import { forgetChromeCheck, improveAgentStatus, improveNote, improveSettings, resolveModel, testKey, unpairImproveAgent } from './improve/worker.js';
import { IMPROVE_BRIDGE } from './improve/settings.js';
import { pair as pairBridge } from './connectors/mcp.worker.js';
import { CaptureQueue, processCapture } from './screenshot.js';
import {
  addProblems, FLOW_MAX_MS, flowLogKey, flowSessionKey, NO_PROBLEMS, videoSize,
  type FlowLog, type FlowSession, type FlowStopReply, type OffscreenMessage, type PageProblem,
  keptKey,
} from './flow/messages.js';
import { deleteFlow, flowReplayEvents, getFlow, putFlow, putReplayEvents, unsentFlows, type FlowRecord } from './flow/store.js';
import { addKept, clearAllKept, forgetKept, makeKeptFlow, resetKept, setKeptState } from './flow/kept.js';

/** Orders the replay's batches: time first, so a restarted service worker still sorts after what it saved before. */
let replaySeq = Date.now() * 1000;
import {
  annotationsKey, handlerConfig, hostPattern, migrateSite, PANEL_REQUEST_KEY, originOf, pairedBridge, SEND_PORT, siteKey, siteSettings, teamOrigins, linkedOrigins, siteBases,
  type CaptureReply, type HelloReply, type OpenTeamNoteReply, type Request, type SiteSettings,
} from './shared.js';

declare const __TEST__: boolean;
/** The Firefox build: no side panel (a sidebar instead), tab capture, offscreen documents or Chrome's model. */
declare const __FIREFOX__: boolean;
/** Firefox's sidebar. Opens only from a user action handled here (a menu click), not from a message. */
const sidebar = () => (chrome as unknown as { sidebarAction: { open(): Promise<void> } }).sidebarAction;

const queue = new CaptureQueue();

// ---- Activation ----

/** The site whose page the user clicked the icon on: activeTab's access, for screenshots. */
const grantKey = (tabId: number) => `grant:${tabId}`;
const startKey = (tabId: number) => `start:${tabId}`;
/** The site the toolbar stays on in this tab, page after page, until the user closes it. */
const keepKey = (tabId: number) => `keep:${tabId}`;
/** A teammate's note the page should open after it mounts (side panel → Open page). */
const openTeamKey = (tabId: number) => `open-team:${tabId}`;
/** A replay made in the side panel for a tab without its toolbar: the toolbar mounts showing it. */
const madeFlowKey = (tabId: number) => `made-flow:${tabId}`;

export const matchPattern = hostPattern;

async function contentLoaded(tabId: number): Promise<boolean> {
  try {
    return (await chrome.tabs.sendMessage(tabId, { type: 'ping' })) === 'pong';
  } catch {
    return false;
  }
}

/**
 * A click on the icon or the shortcut: grants activeTab (so screenshots work on
 * this page), mounts the toolbar, or toggles annotate mode if it is already there.
 */
async function activate(tab: chrome.tabs.Tab | undefined): Promise<void> {
  if (tab?.id === undefined || !originOf(tab.url)) return;
  const tabId = tab.id;
  const origin = originOf(tab.url)!;
  // The start flag tells the content script's next hello that a click mounted it.
  await chrome.storage.session.set({ [grantKey(tabId)]: origin, [startKey(tabId)]: true, [keepKey(tabId)]: origin });
  void showReopenHint(tabId, false);
  if (await contentLoaded(tabId)) {
    const r = await chrome.tabs.sendMessage(tabId, { type: 'activate' }).catch(() => null);
    if (r === 'toggled') await chrome.storage.session.remove(startKey(tabId));
    return;
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['content.js'] });
  } catch (err) {
    console.warn('[agentic-ui] could not inject', err);
  }
}

chrome.action.onClicked.addListener((tab) => void activate(tab));
chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'activate') void activate(tab);
  // Firefox: its sidebar, on the notes of the page in front.
  if (command === 'show-notes') notesSidebar(tab);
});

/**
 * Firefox: opens the sidebar on the notes of the page in `tab` (or `pageUrl`). Only from a
 * user action the extension handles (shortcut, menu item), and called before anything is
 * awaited, or Firefox refuses.
 */
function notesSidebar(tab?: chrome.tabs.Tab, pageUrl?: string): void {
  if (!__FIREFOX__) return;
  void sidebar().open().catch((err: unknown) => console.warn('[agentic-ui] the sidebar didn\'t open', err));
  void (async () => {
    const origin = originOf(pageUrl) ?? (tab?.id !== undefined ? await tabOrigin(tab.id) : null);
    await chrome.storage.session.set({ [PANEL_REQUEST_KEY]: { tab: 'notes', ...(origin ? { origin } : {}), at: Date.now() } });
  })();
}

// activeTab ends when the tab moves to another site (Chrome keeps it within the same site).
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status !== 'loading' || info.url === undefined) return;
  const origin = originOf(info.url);
  void (async () => {
    const granted = (await chrome.storage.session.get(grantKey(tabId)))[grantKey(tabId)];
    await chrome.storage.session.remove([startKey(tabId), openTeamKey(tabId), ...(granted !== origin ? [grantKey(tabId)] : [])]);
  })();
});
chrome.tabs.onRemoved.addListener((tabId) => {
  void chrome.storage.session.remove([grantKey(tabId), startKey(tabId), openTeamKey(tabId), keepKey(tabId)]);
  void forgetKept(tabId);
});

// A page load in a tab the toolbar was opened on: bring it back while the tab stays on that site.
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status !== 'complete') return;
  void (async () => {
    const kept = (await chrome.storage.session.get(keepKey(tabId)))[keepKey(tabId)];
    if (!kept || originOf(tab.url) !== kept || (await contentLoaded(tabId))) return;
    try {
      await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['content.js'] });
    } catch {
      // No access to the page any more: the icon says one click brings it back.
      await showReopenHint(tabId, true);
    }
  })();
});

/** Marks the icon on a tab where the toolbar was on but Chrome won't let it back without a click. */
async function showReopenHint(tabId: number, on: boolean): Promise<void> {
  await chrome.action.setBadgeText({ tabId, text: on ? 'off' : '' }).catch(() => {});
  if (on) await chrome.action.setBadgeBackgroundColor({ tabId, color: '#6f6e77' }).catch(() => {});
  await chrome.action.setTitle({ tabId, title: on ? 'Agentic UI: click to bring the toolbar back on this page' : 'Agentic UI: annotate this page' }).catch(() => {});
}

/** Resolves when the tab has finished loading (or after 30 s). */
function loaded(tabId: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { chrome.tabs.onUpdated.removeListener(listen); clearTimeout(timer); resolve(); };
    const listen = (id: number, info: { status?: string }) => { if (id === tabId && info.status === 'complete') done(); };
    const timer = setTimeout(done, 30_000);
    chrome.tabs.onUpdated.addListener(listen);
    // Already loaded (e.g. the update finished before the listener).
    void chrome.tabs.get(tabId).then((t) => { if (t.status === 'complete' && t.url && t.pendingUrl === undefined) done(); }).catch(done);
  });
}

/**
 * Shows a teammate's note on its page, keeping the extension on: a tab already on the page is
 * brought forward without a reload; otherwise the page loads (in the current tab when it's the
 * same site), and then the toolbar is mounted there with the note's card open. Mounting without a
 * click on the icon needs the user's access to the site, which the side panel asks for first.
 */
async function openTeamNote(url: string, key: string, windowId?: number, send = false, note?: string): Promise<OpenTeamNoteReply> {
  let target: URL;
  try { target = new URL(url); } catch { return { ok: false, reason: 'error', message: `"${url}" isn't a page address.` }; }
  // A tab on the page: the same path, the parameters asked for (others may differ), and the hash route if there is one.
  const samePage = (u?: string) => {
    try {
      const x = new URL(u ?? '');
      return x.origin === target.origin && x.pathname === target.pathname
        && [...target.searchParams].every(([k, v]) => x.searchParams.get(k) === v)
        && (!target.hash || x.hash.split('?')[0] === target.hash.split('?')[0]);
    } catch { return false; }
  };
  const tabs = await chrome.tabs.query({});
  let tab = tabs.find((t) => samePage(t.url) && t.windowId === windowId) ?? tabs.find((t) => samePage(t.url));
  if (tab?.id !== undefined) {
    await chrome.tabs.update(tab.id, { active: true });
    if (tab.windowId !== undefined && tab.windowId !== windowId) await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  } else {
    const [active] = await chrome.tabs.query(windowId !== undefined ? { active: true, windowId } : { active: true, lastFocusedWindow: true });
    const sameSite = originOf(active?.url) === target.origin;
    tab = sameSite && active?.id !== undefined
      ? await chrome.tabs.update(active.id, { url: target.href })
      : await chrome.tabs.create({ url: target.href, ...(windowId !== undefined ? { windowId } : {}) });
    if (tab?.id === undefined) return { ok: false, reason: 'error', message: 'Chrome didn\'t open the page.' };
    // The update starts loading; wait for it before mounting.
    await new Promise((r) => setTimeout(r, 50));
    await loaded(tab.id);
  }
  const tabId = tab.id!;
  // The toolbar is already there: it opens the card itself.
  if (await contentLoaded(tabId)) {
    const shown = await chrome.tabs.sendMessage(tabId, { type: 'open-team-note', key, send, ...(note ? { note } : {}) }).catch(() => null);
    if (shown === 'shown') return { ok: true };
  }
  if (!(await chrome.permissions.contains({ origins: [matchPattern(target.origin)] }))) {
    return { ok: false, reason: 'no-access', message: 'The page is open. Click the extension icon on it to see the note.' };
  }
  await chrome.storage.session.set({ [startKey(tabId)]: true, [openTeamKey(tabId)]: note ? { key, note } : send ? { key, send } : key });
  if (await contentLoaded(tabId)) {
    await chrome.tabs.sendMessage(tabId, { type: 'activate' }).catch(() => null);
    return { ok: true };
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['content.js'] });
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: 'error', message: `Couldn't turn the extension on there: ${err instanceof Error ? err.message : String(err)}` };
  }
}

// ---- Menus, side panel, auto-loaded sites ----

chrome.runtime.onInstalled.addListener((details) => {
  // A first install opens Get started: what the extension does, and where to begin.
  if (details.reason === 'install' && !__TEST__) void chrome.tabs.create({ url: chrome.runtime.getURL('options.html#welcome') });
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'drafts', title: 'Show notes', contexts: ['action'] });
    chrome.contextMenus.create({ id: 'settings', title: 'Settings', contexts: ['action'] });
    // Firefox opens its sidebar from the extension's own menu items, not from the toolbar's Notes button.
    if (__FIREFOX__) chrome.contextMenus.create({ id: 'page-notes', title: 'Show Agentic UI notes', contexts: ['page', 'selection', 'link', 'image'], documentUrlPatterns: ['http://*/*', 'https://*/*'] });
  });
  if (!__FIREFOX__) void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
  void migrateSites().then(syncContentScripts);
});
chrome.runtime.onStartup.addListener(() => { void syncContentScripts(); void resetKept(); });

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'page-notes') notesSidebar(tab, info.pageUrl);
  if (info.menuItemId === 'drafts') {
    if (__FIREFOX__) notesSidebar(tab);
    else if (tab?.windowId !== undefined) void chrome.sidePanel.open({ windowId: tab.windowId });
  }
  if (info.menuItemId === 'settings') void chrome.runtime.openOptionsPage();
});

/** Rewrites site settings saved by older versions in the current shape. */
async function migrateSites(): Promise<void> {
  const all = (await chrome.storage.sync.get(null)) as Record<string, unknown>;
  const set: Record<string, SiteSettings> = {};
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith('site:')) continue;
    const next = migrateSite(v as SiteSettings);
    if (next !== v) set[k] = next;
  }
  if (Object.keys(set).length) await chrome.storage.sync.set(set);
}

/** Registers the content script on sites set to load pins without a click, where the user granted access. */
async function syncContentScripts(): Promise<void> {
  const all = (await chrome.storage.sync.get(null)) as Record<string, unknown>;
  const patterns = new Set<string>();
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith('site:') || !(v as SiteSettings).autoLoad) continue;
    const pattern = matchPattern(k.slice(5));
    if (await chrome.permissions.contains({ origins: [pattern] })) patterns.add(pattern);
  }
  await chrome.scripting.unregisterContentScripts({ ids: ['autoload'] }).catch(() => {});
  if (patterns.size > 0) {
    await chrome.scripting.registerContentScripts([{ id: 'autoload', matches: [...patterns], js: ['content.js'], runAt: 'document_idle', persistAcrossSessions: true }]);
  }
}

// ---- Connectors ----

function known(name: string): { c: Connector; w: ConnectorWorker | undefined } {
  const c = connector(name);
  if (!c) throw new Error(`unknown connector ${name}`);
  return { c, w: worker(name) };
}

/**
 * The team's notes for a site: its own, and those filed from each site it shows notes from
 * (`teamFrom`), read with that site's tracker settings over this one's. Linked notes say where
 * they were filed; a ticket with notes from both shows once.
 */
async function siteTeam(c: Connector, w: ConnectorWorker | undefined, fn: NonNullable<ConnectorWorker['actions']>[string], origin: string, args: Record<string, unknown>): Promise<TeamNote[]> {
  const lists = await Promise.all(teamOrigins(origin, await chrome.storage.sync.get(null)).map(async (o) => {
    if (o === origin) return (await fn(actionContext(c, w, origin), args)) as TeamNote[];
    const notes = ((await fn(actionContext(c, w, o, [origin, o]), args).catch(() => [])) ?? []) as TeamNote[];
    return notes.map((t) => ({ ...t, lines: [...t.lines, `Filed on ${new URL(o).host}`] }));
  }));
  const seen = new Set<string>();
  return lists.flat().filter((t) => !seen.has(`${t.key}|${t.annotation.id}`) && !!seen.add(`${t.key}|${t.annotation.id}`));
}

const readNotes = async (origin: string) => {
  const key = annotationsKey(origin);
  return ((await chrome.storage.local.get(key))[key] as Annotation[] | undefined) ?? [];
};

// Note writes go one at a time, each on the latest stored list.
let noteWrites: Promise<unknown> = Promise.resolve();

/** `layers`: the sites whose overrides make up the settings, in order (default: just `origin`). */
function actionContext(c: Connector, w: ConnectorWorker | undefined, origin: string, layers: string[] = [origin]): ActionContext {
  return {
    origin,
    config: () => handlerConfig(c.name, ...layers),
    handler: async () => {
      if (!w) throw new Error(`${c.title} sends from the page, not the extension`);
      return w.create(origin);
    },
    note: async (id) => (await readNotes(origin)).find((a) => a.id === id),
    updateNote(id, fn) {
      const run = noteWrites.then(async () => {
        const list = await readNotes(origin);
        let out: Annotation | undefined;
        const next = list.map((a) => (a.id === id ? (out = fn(a)) : a));
        if (out) await chrome.storage.local.set({ [annotationsKey(origin)]: next });
        return out;
      });
      noteWrites = run.catch(() => {});
      return run;
    },
  };
}

/** The handler that sends for a site, in the service worker. Page connectors (the clipboard) send in the page. */
async function networkHandler(name: string, origin: string): Promise<Handler> {
  const { c, w } = known(name);
  return actionContext(c, w, origin).handler();
}

async function available(name: string, origin: string): Promise<boolean> {
  const { c, w } = known(name);
  const ctx = actionContext(c, w, origin);
  if (w?.available) return w.available(ctx);
  if (c.settings) return validateConfig(c.settings.schema, await ctx.config()).ok;
  return true;
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== SEND_PORT || port.sender?.id !== chrome.runtime.id) return;
  port.onMessage.addListener((msg: { handler: string; origin: string; batch: Annotation[] }) => {
    void (async () => {
      let res: HandlerResult;
      try {
        const h = await networkHandler(msg.handler, msg.origin);
        const config = await handlerConfig(msg.handler, msg.origin);
        res = await h.send(msg.batch, {
          toMarkdown,
          config,
          // Reported as each note finishes, so the caller saves it before the rest of the batch.
          onResult: (result) => { try { port.postMessage({ type: 'result', result }); } catch { /* caller gone */ } },
        });
      } catch (err) {
        res = { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
      try { port.postMessage({ type: 'done', res }); } catch { /* caller gone */ }
    })();
  });
});

// ---- Messages ----

/** The sites linked to a site (both ways), and their saved settings by origin. */
async function linkedSites(origin: string): Promise<{ others: string[]; settings: (origin: string) => SiteSettings | undefined }> {
  const all = await chrome.storage.sync.get(null);
  return {
    others: linkedOrigins(origin, all),
    settings: (o) => { const s = all[siteKey(o)] as SiteSettings | undefined; return s ? migrateSite(s) : undefined; },
  };
}

/**
 * Mounts the toolbar on a tab that keeps its last minutes but has the toolbar hidden, showing
 * a replay just made of them. False when it can't (another site now, the page's own toolbar).
 */
async function mountWithFlow(tabId: number, flow: FlowRecord): Promise<boolean> {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  if (!tab || (await tabOrigin(tabId)) !== flow.origin || !(await contentLoaded(tabId))) return false;
  // Like a click on the icon (the toolbar then stays on across the site's pages), but not annotating.
  await chrome.storage.session.set({ [startKey(tabId)]: true, [keepKey(tabId)]: flow.origin, [madeFlowKey(tabId)]: flow.id });
  const shown = await chrome.tabs.sendMessage(tabId, { type: 'mount-flow' }, { frameId: 0 }).then((r) => r === 'shown', () => false);
  if (!shown) await chrome.storage.session.remove([startKey(tabId), madeFlowKey(tabId)]);
  return shown;
}

async function hello(sender: chrome.runtime.MessageSender): Promise<HelloReply | { mount: false }> {
  const tab = sender.tab;
  const origin = originOf(tab?.url ?? sender.url);
  if (tab?.id === undefined || sender.frameId !== 0 || !origin) return { mount: false };
  const tabId = tab.id;
  const site = await siteSettings(origin);
  const session = await chrome.storage.session.get([startKey(tabId), grantKey(tabId), flowSessionKey(tabId), openTeamKey(tabId), keepKey(tabId), madeFlowKey(tabId)]);
  const started = !!session[startKey(tabId)];
  const kept = session[keepKey(tabId)] === origin;
  const wanted = session[openTeamKey(tabId)] as string | { key: string; send?: boolean; note?: string } | undefined;
  const openNote = typeof wanted === 'object' ? wanted.note : undefined;
  const openTeam = openNote ? undefined : typeof wanted === 'string' ? wanted : wanted?.key;
  const openTeamSend = typeof wanted === 'object' && !!wanted.send;
  if (wanted) await chrome.storage.session.remove(openTeamKey(tabId));
  const madeId = session[madeFlowKey(tabId)] as string | undefined;
  if (madeId) await chrome.storage.session.remove(madeFlowKey(tabId));
  const madeFlow = madeId ? await getFlow(madeId).catch(() => undefined) : undefined;
  const saved = session[flowSessionKey(tabId)] as FlowSession | undefined;
  // With its counts so far, so the toolbar shows them right after a page load.
  const flow = saved ? { ...saved, counts: (await flowLog(saved.id)).counts } : null;
  await chrome.storage.session.remove(startKey(tabId));
  // A registered content script runs on every port of a host; mount only where asked,
  // or where a flow is being recorded (the toolbar comes back after a page load).
  // or where the toolbar was opened earlier in this tab (it stays on across the site's pages).
  if (!started && !kept && !site.autoLoad && !flow) return { mount: false };

  const nonce = crypto.randomUUID().replace(/-/g, '');
  await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, world: 'MAIN', files: ['main.js'] });
  await chrome.scripting.executeScript({
    target: { tabId, frameIds: [0] }, world: 'MAIN',
    func: (n: string) => (window as unknown as { __agenticUIExtStart?: (n: string) => void }).__agenticUIExtStart?.(n),
    args: [nonce],
  });
  const commands = await chrome.commands.getAll();
  const connected = await connectedDestinations();
  return {
    nonce, origin, site,
    handlers: siteConnectors(origin, site, connected).map(info),
    noDestination: !siteDestination(site, connected),
    ...await (async () => {
      const { others, settings } = await linkedSites(origin);
      const all = await chrome.storage.sync.get(null);
      return { team: teamConnectors(origin, site, others, settings, connected).map((c) => c.name), linked: others, bases: siteBases([origin, ...others], all) };
    })(),
    canCapture: __TEST__ || session[grantKey(tabId)] === origin,
    shortcut: commands.find((c) => c.name === 'activate')?.shortcut ?? '',
    // Opened to show a teammate's note: the toolbar comes up showing it, not in annotate mode.
    annotate: started && !openTeam && !openNote && !madeFlow,
    ...(madeFlow ? { madeFlow } : {}),
    ...(openTeam ? { openTeam, ...(openTeamSend ? { openTeamSend } : {}) } : {}),
    ...(openNote ? { openNote } : {}),
    flow,
    ...(await (async () => {
      // Several can wait (each discard used to show the next one on the next load): say how many.
      const waiting = flow ? [] : await unsentFlows(origin).catch(() => []);
      return { unsentFlow: waiting[0] ?? null, ...(waiting.length > 1 ? { unsentCount: waiting.length } : {}) };
    })()),
    test: __TEST__,
  };
}

async function capture(sender: chrome.runtime.MessageSender, req: Extract<Request, { type: 'capture' }>['req']): Promise<CaptureReply> {
  const tab = sender.tab;
  if (!tab?.id || tab.windowId === undefined) return { ok: false, reason: 'error', message: 'no tab' };
  if (!tab.active) return { ok: false, reason: 'error', message: 'The tab is not in front, so it can\'t be captured.' };
  try {
    const png = await queue.run(() => chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' }));
    const { dataUrl, rect } = await processCapture(png, req);
    return { ok: true, screenshot: { dataUrl, rect } };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const noPermission = /permission|activeTab|<all_urls>|Cannot access/i.test(message);
    return { ok: false, reason: noPermission ? 'no-permission' : 'error', message };
  }
}

// ---- Flow recording ----
// The service worker gets a capture stream ID for the tab; the offscreen document
// (offscreen.ts) records it. One flow at a time: there is one offscreen document.

const toOffscreen = <T>(msg: OffscreenMessage) => chrome.runtime.sendMessage(msg) as Promise<T | undefined>;

async function ensureOffscreen(): Promise<void> {
  if (__FIREFOX__) throw new Error('Firefox has no offscreen documents.');
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: [chrome.offscreen.Reason.USER_MEDIA], justification: 'Records the tab while the user records a flow, and runs Chrome\'s on-device model to draft tickets.' });
}

// Chrome's built-in model runs in the offscreen document when the worker has no Prompt API.
// The document stays while a flow records; otherwise it is closed after each use.
const offscreenAi = {
  async status(): Promise<string> {
    await ensureOffscreen();
    try {
      const r = await toOffscreen<{ ok: boolean; status?: string }>({ target: 'offscreen', type: 'ai-status' });
      return r?.status ?? 'unsupported';
    } finally { await releaseOffscreen(); }
  },
  async run(req: { system: string; user: string; image?: string; schema: unknown }): Promise<string> {
    await ensureOffscreen();
    try {
      const r = await toOffscreen<{ ok: boolean; text?: string; message?: string }>({ target: 'offscreen', type: 'ai-run', req });
      if (!r?.ok || typeof r.text !== 'string') throw new Error(r?.message ?? 'Chrome\'s built-in model didn\'t answer.');
      return r.text;
    } finally { await releaseOffscreen(); }
  },
};

async function releaseOffscreen(): Promise<void> {
  if (!__FIREFOX__ && !(await flowTab())) await chrome.offscreen.closeDocument().catch(() => {});
}

/** The tab being recorded, if any. */
async function flowTab(): Promise<{ tabId: number; flow: FlowSession } | null> {
  const all = await chrome.storage.session.get(null);
  for (const [k, v] of Object.entries(all)) if (k.startsWith('flow:')) return { tabId: Number(k.slice(5)), flow: v as FlowSession };
  return null;
}

/**
 * The site of the page a message came from. Firefox leaves `tab.url` out without the tabs
 * permission or lasting access to the site; the top frame's own URL is the page's.
 */
function senderOrigin(sender: chrome.runtime.MessageSender): string | null {
  return originOf(sender.tab?.url ?? (sender.frameId === 0 ? sender.url : undefined)) ?? null;
}

/** The site open in a tab, for the side panel, where Firefox may hide the tab's URL: what the extension recorded for the tab. */
async function tabOrigin(tabId: number): Promise<string | null> {
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  const fromTab = originOf(tab?.url);
  if (fromTab) return fromTab;
  // A URL that isn't a web page (a new tab, a file): no site, whatever was kept for the tab before.
  if (!tab || tab.url !== undefined) return null;
  // The page's own answer: its content script knows where it is.
  const fromPage = await chrome.tabs.sendMessage(tabId, { type: 'origin' }, { frameId: 0 }).then((o: unknown) => (typeof o === 'string' ? originOf(o) : null), () => null);
  if (fromPage) return fromPage;
  const s = await chrome.storage.session.get([keptKey(tabId), keepKey(tabId), grantKey(tabId)]);
  const meta = s[keptKey(tabId)] as { origin?: string } | undefined;
  return originOf(meta?.origin ?? (s[keepKey(tabId)] as string | undefined) ?? (s[grantKey(tabId)] as string | undefined)) ?? null;
}

async function flowStart(sender: chrome.runtime.MessageSender, viewport: { width: number; height: number; dpr: number }, page: { url: string; title: string }, replay = false): Promise<FlowSession> {
  const tabId = sender.tab?.id;
  const origin = senderOrigin(sender);
  if (tabId === undefined || !origin) throw new Error('This page can\'t be recorded.');
  const current = await flowTab();
  if (current?.tabId === tabId) return current.flow;
  if (current) throw new Error('A flow is already being recorded in another tab. Stop it there first.');
  if (__FIREFOX__) return replayOnlyStart(tabId, origin, viewport, page);
  let streamId: string;
  try {
    // Firefox has no tabCapture (its toolbar has no Flow button); the constant drops the call from that build.
    streamId = __FIREFOX__ ? '' : await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!/invoked|activeTab/i.test(message)) throw err;
    // Chrome only lets an extension record a tab after a click on its icon (or the shortcut) on that page.
    const shortcut = (await chrome.commands.getAll()).find((c) => c.name === 'activate')?.shortcut;
    throw new Error(`To record this page, click the extension icon${shortcut ? ` or press ${shortcut}` : ''} first, then press Flow.`);
  }
  // A replay holds the page's text: never where the site's screenshots are off.
  if (replay && (await siteSettings(origin)).screenshots === false) throw new Error('Replay is off on this site because screenshots are. Record a video only, or turn on screenshots in Sites.');
  await ensureOffscreen();
  const id = crypto.randomUUID();
  const r = await toOffscreen<{ ok: boolean; message?: string }>({ target: 'offscreen', type: 'start', req: { id, origin, page: { url: sanitizeUrl(page.url), title: page.title.slice(0, 200) }, streamId, ...videoSize(viewport), maxMs: FLOW_MAX_MS, ...(replay ? { replay: true } : {}) } });
  if (!r?.ok) throw new Error(r?.message ?? 'The recording didn\'t start.');
  const flow: FlowSession = { id, origin, startedAt: Date.now(), ...(replay ? { replay: true } : {}) };
  await chrome.storage.session.set({ [flowSessionKey(tabId)]: flow });
  return flow;
}

// Firefox can't capture a tab, so its flows are the page's replay alone: the page sends its
// DOM events ('flow-replay') as it does for "Video + replay", and nothing records a video.

async function replayOnlyStart(tabId: number, origin: string, viewport: { width: number; height: number }, page: { url: string; title: string }): Promise<FlowSession> {
  if ((await siteSettings(origin)).screenshots === false) throw new Error('In Firefox a flow is a replay of the page, and replays are off on this site because screenshots are. Turn on screenshots in Sites to record flows.');
  const startedAt = Date.now();
  const flow: FlowRecord = {
    id: crypto.randomUUID(), origin, startedAt, page: { url: sanitizeUrl(page.url), title: page.title.slice(0, 200) },
    mimeType: '', bytes: 0, width: Math.round(viewport.width), height: Math.round(viewport.height), replay: true,
  };
  await putFlow(flow);
  const session: FlowSession = { id: flow.id, origin, startedAt, replay: true };
  await chrome.storage.session.set({ [flowSessionKey(tabId)]: session });
  return session;
}

/** Ends the replay-only flow being recorded: its length and size. `endedBy` when it wasn't the user's Stop. */
let replayOnlyEnding: Promise<FlowRecord | null> | null = null;
function replayOnlyFinish(endedBy?: string): Promise<FlowRecord | null> {
  replayOnlyEnding ??= (async () => {
    const cur = await flowTab();
    const flow = cur && (await getFlow(cur.flow.id));
    if (!cur || !flow) return null;
    const events = await flowReplayEvents(flow.id).catch(() => null);
    const done: FlowRecord = { ...flow, durationMs: Date.now() - flow.startedAt, bytes: events ? JSON.stringify(events).length : 0, ...(endedBy ? { endedBy } : {}) };
    await putFlow(done);
    return done;
  })().finally(() => { replayOnlyEnding = null; });
  return replayOnlyEnding;
}

/** Firefox: the 5-minute limit, checked as the page reports its problems each second. */
async function replayOnlyLimit(flow: FlowSession): Promise<void> {
  if (Date.now() - flow.startedAt < FLOW_MAX_MS) return;
  const done = await replayOnlyFinish('limit');
  if (done) await flowEnded(done);
}

/** Opens a recording's page next to the tab it came from. */
async function openFlow(id: string, tabId?: number): Promise<void> {
  const tab = tabId !== undefined ? await chrome.tabs.get(tabId).catch(() => null) : null;
  const url = chrome.runtime.getURL(`flow.html?id=${encodeURIComponent(id)}`);
  // Next to the page, in its window; where Chrome won't place it there, a tab of its own.
  try {
    await chrome.tabs.create({ url, ...(tab?.id !== undefined ? { windowId: tab.windowId, openerTabId: tab.id, index: tab.index + 1 } : {}) });
  } catch (err) {
    console.warn('[agentic-ui] opening the recording next to its page failed', err);
    await chrome.tabs.create({ url });
  }
}

async function flowLog(id: string): Promise<FlowLog> {
  return ((await chrome.storage.session.get(flowLogKey(id)))[flowLogKey(id)] as FlowLog | undefined) ?? { events: [], counts: { ...NO_PROBLEMS } };
}

/** The page's new problems, added to the recording's log. Answers the counts so far. */
async function flowProblems(sender: chrome.runtime.MessageSender, problems: PageProblem[]) {
  const tabId = sender.tab?.id;
  const cur = await flowTab();
  if (tabId === undefined || cur?.tabId !== tabId) return null;
  if (__FIREFOX__) void replayOnlyLimit(cur.flow);
  const log = await flowLog(cur.flow.id);
  if (!problems.length) return log.counts;
  const next = addProblems(log, cur.flow.startedAt, problems);
  await chrome.storage.session.set({ [flowLogKey(cur.flow.id)]: next });
  return next.counts;
}

/**
 * After a recording ends: keep its problem log with it, forget it, and free the recorder.
 * The page's toolbar asks for its title and description.
 */
async function flowDone(tabId: number, flow: FlowRecord): Promise<FlowRecord> {
  const log = await flowLog(flow.id);
  const done: FlowRecord = { ...flow, events: log.events, counts: log.counts };
  await putFlow(done).catch(() => {});
  await chrome.storage.session.remove([flowSessionKey(tabId), flowLogKey(flow.id)]);
  if (!__FIREFOX__) await chrome.offscreen.closeDocument().catch(() => {});
  return done;
}

async function flowStop(sender: chrome.runtime.MessageSender): Promise<FlowRecord> {
  const tabId = sender.tab?.id;
  const current = await flowTab();
  if (tabId === undefined || current?.tabId !== tabId) throw new Error('No flow is being recorded in this tab.');
  if (__FIREFOX__) {
    const done = await replayOnlyFinish();
    if (!done) {
      await chrome.storage.session.remove(flowSessionKey(tabId));
      throw new Error('The recording was lost.');
    }
    return flowDone(tabId, done);
  }
  const r = await toOffscreen<FlowStopReply>({ target: 'offscreen', type: 'stop' }).catch(() => undefined);
  if (!r?.ok) {
    await chrome.storage.session.remove(flowSessionKey(tabId));
    throw new Error(r?.message ?? 'The recording was lost.');
  }
  return flowDone(tabId, r.flow);
}

/** The recorder stopped on its own: the time limit, or the tab closed. */
async function flowEnded(flow: FlowRecord): Promise<void> {
  const current = await flowTab();
  if (!current || current.flow.id !== flow.id) return;
  const done = await flowDone(current.tabId, flow);
  if (!(await chrome.tabs.get(current.tabId).then(() => true, () => false))) return;
  // The toolbar asks for the title and description; where it isn't on the page, the recording's page does.
  const told = await chrome.tabs.sendMessage(current.tabId, { type: 'flow-ended', flow: done }).then((r) => r === 'shown', () => false);
  if (!told) await openFlow(flow.id, current.tabId);
}

chrome.tabs.onRemoved.addListener((tabId) => void flowTab().then((cur) => {
  if (cur?.tabId !== tabId) return;
  if (__FIREFOX__) void replayOnlyFinish('tab-closed').then((done) => (done ? flowEnded(done) : undefined));
  else void toOffscreen({ target: 'offscreen', type: 'stop', endedBy: 'tab-closed' }).catch(() => {});
}));

// A page load in the recorded tab: bring the toolbar back where the site allows it.
// Without site access it stays away until the icon is clicked; the recording goes on.
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status !== 'complete') return;
  void (async () => {
    const cur = await flowTab();
    const origin = originOf(tab.url);
    if (cur?.tabId !== tabId || !origin || (await contentLoaded(tabId))) return;
    if (!(await chrome.permissions.contains({ origins: [matchPattern(origin)] }))) return;
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['content.js'] }).catch(() => {});
  })();
});

async function handle(msg: Request, sender: chrome.runtime.MessageSender): Promise<unknown> {
  switch (msg.type) {
    case 'flow-start': return flowStart(sender, msg.viewport, msg.page, msg.replay);
    case 'flow-replay': {
      // Only from the tab being recorded, and only while it records a replay.
      const cur = await flowTab();
      if (!cur?.flow.replay || cur.tabId !== sender.tab?.id || sender.frameId !== 0 || !Array.isArray(msg.events) || !msg.events.length) return false;
      await putReplayEvents(cur.flow.id, replaySeq++, msg.events);
      return true;
    }
    case 'kept': {
      // Only the top frame of a tab on a site that keeps its last minutes, with screenshots on.
      const tabId = sender.tab?.id;
      const origin = senderOrigin(sender);
      if (tabId === undefined || !origin || sender.frameId !== 0 || !Array.isArray(msg.batches)) return false;
      const site = await siteSettings(origin);
      if (!site.keepReplay || site.screenshots === false) return false;
      // The answer lists stylesheets the page should send again.
      return addKept(tabId, origin, msg.page ?? { url: sender.tab?.url ?? '', title: sender.tab?.title ?? '' }, msg.batches);
    }
    case 'kept-state': {
      const tabId = sender.tab?.id;
      const origin = senderOrigin(sender);
      if (tabId === undefined || !origin || sender.frameId !== 0) return false;
      await setKeptState(tabId, origin, msg.state, msg.stats);
      return true;
    }
    case 'kept-make': {
      // From the side panel only.
      if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL('sidepanel.html'))) throw new Error('Only the side panel makes replays.');
      if ((await flowTab())?.tabId === msg.tabId) throw new Error('A flow is being recorded in this tab. Stop it first.');
      const flow = await makeKeptFlow(msg.tabId, msg.from, msg.to);
      // The flow form opens on the page's toolbar; without one, the recording's page opens.
      let told = await chrome.tabs.sendMessage(msg.tabId, { type: 'flow-made', flow }, { frameId: 0 }).then((r) => r === 'shown', () => false);
      // The toolbar is hidden on the page: bring it up showing the replay's form.
      if (!told) told = await mountWithFlow(msg.tabId, flow);
      if (!told) await openFlow(flow.id, msg.tabId);
      return { id: flow.id, onPage: told };
    }
    case 'tab-origin':
      // For the extension's own pages (the side panel), never for a page asking about another tab.
      if (sender.id !== chrome.runtime.id || sender.tab?.url?.startsWith('http') || !sender.url?.startsWith(chrome.runtime.getURL(''))) return null;
      return tabOrigin(msg.tabId);
    case 'kept-clear': {
      if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL('sidepanel.html'))) throw new Error('Only the side panel clears what\'s kept.');
      // The pages start a new piece right away (a batch of an old piece would be dropped).
      for (const t of await clearAllKept()) void chrome.tabs.sendMessage(t, { type: 'kept-restart' }, { frameId: 0 }).catch(() => {});
      return true;
    }
    case 'flow-stop': return flowStop(sender);
    case 'flow-open': await openFlow(msg.id, sender.tab?.id); return true;
    case 'flow-delete': await deleteFlow(msg.id); return true;
    case 'flow-delete-unsent': {
      // From the page: its own site's recordings only.
      const origin = senderOrigin(sender);
      if (!origin || sender.frameId !== 0) return 0;
      const waiting = await unsentFlows(origin);
      for (const f of waiting) await deleteFlow(f.id);
      return waiting.length;
    }
    case 'flow-problems': return flowProblems(sender, msg.problems);
    case 'flow-events': {
      const cur = await flowTab();
      return cur && cur.tabId === sender.tab?.id ? (await flowLog(cur.flow.id)).events : [];
    }
    case 'flow-ended': await flowEnded(msg.flow); return true;
    case 'hello': return hello(sender);
    case 'improve-settings': return improveSettings(msg.origin, offscreenAi.status);
    case 'improve': return improveNote(msg.origin, msg.note, { flowSteps: msg.flowSteps, clarified: msg.clarified }, offscreenAi);
    case 'improve-test': return testKey(msg.provider, msg.apiKey, msg.ollamaUrl);
    case 'improve-agent': {
      if (msg.action === 'pair') return pairBridge(IMPROVE_BRIDGE, msg.code);
      if (msg.action === 'unpair') { await unpairImproveAgent(); return true; }
      return improveAgentStatus();
    }
    case 'improve-status': {
      forgetChromeCheck();
      let r = await resolveModel(msg.origin ?? '', offscreenAi.status);
      // The coding agent's name comes from the bridge's sessions: ask it, so the settings name the agent running now.
      if (r.model?.kind === 'agent' && !msg.origin) { await improveAgentStatus(); r = await resolveModel('', offscreenAi.status); }
      return r.model;
    }
    case 'open-team-note': return openTeamNote(msg.url, msg.key, msg.windowId, !!msg.send, msg.note);
    case 'capture': return capture(sender, msg.req);
    case 'available': return available(msg.handler, msg.origin).catch(() => false);
    case 'frames': {
      const b = await pairedBridge(msg.origin);
      if (!b) return msg.frames.map(() => null);
      return mcp({ port: b.port, token: b.token }, { events: false }).resolveServerFrames(msg.frames as never);
    }
    case 'connector-action': {
      const { c, w } = known(msg.connector);
      const fn = w?.actions?.[msg.action];
      if (!fn) throw new Error(`${c.title} has no action ${msg.action}`);
      const args = msg.args ?? {};
      // Every connector lists the team's notes with its `team` action (see Connector.teamNotes).
      if (msg.action === 'team') return siteTeam(c, w, fn, msg.origin, args);
      // Pick and Release on a note filed from a linked site: with that site's settings (its repo or project).
      const from = typeof args.from === 'string' ? args.from : '';
      if (from && from !== msg.origin && teamOrigins(msg.origin, await chrome.storage.sync.get(null)).includes(from)) {
        return fn(actionContext(c, w, from, [msg.origin, from]), args);
      }
      return fn(actionContext(c, w, msg.origin), args);
    }
    case 'open-options': {
      // With an origin, the page adds that site's settings card if it isn't there yet.
      // With `tour`, the page starts its tour (the side panel's tour goes on to it).
      const params = new URLSearchParams({ ...(msg.origin ? { site: msg.origin } : {}), ...(msg.tour ? { tour: '1' } : {}) }).toString();
      const query = params ? `?${params}` : '';
      if (msg.section || query) await chrome.tabs.create({ url: chrome.runtime.getURL(`options.html${query}#${msg.section ?? 'sites'}`) });
      else await chrome.runtime.openOptionsPage();
      return true;
    }
    case 'zoom': return sender.tab?.id !== undefined ? chrome.tabs.getZoom(sender.tab.id) : null;
    case 'open-export': {
      const query = msg.origin ? `?site=${encodeURIComponent(msg.origin)}` : '';
      await chrome.tabs.create({ url: chrome.runtime.getURL(`export.html${query}`) });
      return true;
    }
    case 'open-sidepanel': {
      // Needs the click's user gesture, so it's called before anything else is awaited.
      // The toolbar falls back to its own list, or to explaining the menu item.
      const windowId = sender.tab?.windowId;
      // Firefox opens its sidebar only from the extension's own user actions (shortcut, menu
      // items), never from a click on the page: the toolbar shows its own list instead.
      if (__FIREFOX__) return false;
      if (windowId === undefined) return false;
      const opening = chrome.sidePanel.open({ windowId });
      // The panel reads this when it loads, or right away if it's already open.
      if (msg.tab) await chrome.storage.session.set({ [PANEL_REQUEST_KEY]: { tab: msg.tab, origin: msg.origin, at: Date.now(), ...(msg.tour ? { tour: true } : {}) } });
      try { await opening; return true; } catch { return false; }
    }
    case 'sync-content-scripts': await syncContentScripts(); return true;
    case 'toolbar-closed':
      if (sender.tab?.id !== undefined) await chrome.storage.session.remove([keepKey(sender.tab.id), startKey(sender.tab.id)]);
      return true;
    case 'npm-toolbar':
      if (sender.tab?.id !== undefined) {
        await chrome.action.setTitle({ tabId: sender.tab.id, title: 'Agentic UI: this page already runs the npm toolbar' });
      }
      return true;
  }
}

// The agent's questions as Chrome notifications when the note's page isn't in front.
watchAsks({
  toolbarIn: (tabId) => chrome.tabs.sendMessage(tabId, { type: 'has-toolbar' }).then((r) => r === true, () => false),
  answer: async ({ origin, note, ask }, behavior) => {
    const { c, w } = known('mcp');
    await w!.actions!.answer!(actionContext(c, w, origin), { id: note, askId: ask, behavior });
  },
});

chrome.runtime.onMessage.addListener((msg: Request, sender, sendResponse) => {
  // Messages for the offscreen recorder are answered there.
  if (sender.id !== chrome.runtime.id || (msg as { target?: string }).target === 'offscreen') return false;
  handle(msg, sender).then(
    (r) => sendResponse({ ok: true, value: r }),
    (err: unknown) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
  );
  return true;
});

// Kept for tests: lets Playwright activate a tab without clicking the toolbar icon.
if (__TEST__) (self as unknown as { __agenticUI: unknown }).__agenticUI = { activate, syncContentScripts, siteKey };

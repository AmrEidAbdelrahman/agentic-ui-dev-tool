// Storage layout and messages shared by the extension's contexts.
//
// chrome.storage.sync (follows the Chrome profile; 8 KB per key, 100 KB total):
//   agentic-ui:toolbar:settings  toolbar shortcut, position, theme
//   site:<origin>                per-site settings (SiteSettings)
//   handler:<name>               a handler's non-secret settings
// chrome.storage.local (this computer only; unlimitedStorage):
//   agentic-ui:<origin>:annotations   notes for one site, with screenshots
//   secret:handler:<name>             a handler's secret fields (writeOnly)
//   bridge:<origin>                   the paired bridge for a localhost origin (port, token)
//   agentic-ui:tours                  ids of the guided tours already seen (tours.ts)

import type { Annotation } from '@agentic-ui/core';

export const TOOLBAR_SETTINGS_KEY = 'agentic-ui:toolbar:settings';
export const annotationsKey = (origin: string) => `agentic-ui:${origin}:annotations`;
export const siteKey = (origin: string) => `site:${origin}`;
export const handlerKey = (name: string) => `handler:${name}`;
export const secretKey = (name: string) => `secret:handler:${name}`;
/** A site's own connection's secrets (tokens), in chrome.storage.local only. */
export const siteSecretKey = (origin: string, name: string) => `secret:site:${origin}:handler:${name}`;
export const bridgeKey = (origin: string) => `bridge:${origin}`;
export const ANNOTATIONS_KEY = /^agentic-ui:(.+):annotations$/;
/** Which extra details notes include (see DETAILS). Synced, and part of team presets. */
export const DETAILS_KEY = 'agentic-ui:details';
/** chrome.storage.session: what the side panel should show when it opens ({ tab, origin, at }). */
export const PANEL_REQUEST_KEY = 'agentic-ui:panel-request';

export type Env = 'dev' | 'staging' | 'prod';

export interface BuildSource {
  kind: 'none' | 'meta' | 'global' | 'url';
  /** meta: the tag's name; global: a dotted path such as `__APP__.version`; url: a same-origin path such as `/version.json`. */
  value?: string;
  /** url only: the JSON field holding the version, e.g. `commit`. Empty means the response text is the version. */
  field?: string;
}

export interface SiteSettings {
  env?: Env;
  build?: BuildSource;
  /** Default true. */
  screenshots?: boolean;
  /**
   * Flows record the page's DOM (rrweb) along with the video, for a replay and for agents
   * to read. Default false: video only. Never when screenshots are off: a replay holds the page's text.
   */
  flowReplay?: boolean;
  /**
   * Keep the last 3 minutes of the page's DOM while the toolbar is on it, so the Replay tab
   * in the side panel can turn part of them into a replay after an issue shows up. Default
   * false. Never when screenshots are off.
   */
  keepReplay?: boolean;
  /**
   * The destination (tracker or Slack) this site's notes go to, by connector name; null for none.
   * Default: the only connected destination, when exactly one is (see connectors/index.ts).
   */
  destination?: string | null;
  /** The coding agent button. Default: on for localhost. */
  agent?: boolean;
  /** @deprecated Before one destination per site: the site's buttons. Moved to `destination` and `agent` by `migrateSite`. */
  handlers?: string[];
  /**
   * Per-connector settings for this site. Usually overrides of the default connection from the
   * connector's `siteSchema`, e.g. `{ jira: { project: 'SHOP' } }`; for a connector in `ownConfig`,
   * its whole connection without secrets.
   */
  connectors?: Record<string, Record<string, unknown>>;
  /**
   * Destinations this site connects to on its own (another Jira site, token, project…) instead of
   * the default connection. Their secrets are in local storage under `siteSecretKey`.
   */
  ownConfig?: string[];
  /** @deprecated Before connectors: the Jira project override. Moved to `connectors.jira.project` by `migrateSite`. */
  jiraProject?: string;
  /** Pins load without a click (needs host permission for the site). */
  autoLoad?: boolean;
  /** URL parameters to keep in notes (others are dropped for privacy), e.g. ['tab', 'variant']. */
  keepParams?: string[];
  /**
   * Values to read from the page, one per line: `Label = window.path.to.value` or
   * `Label = meta name`. For feature flags, experiments or the signed-in role.
   */
  pageValues?: string;
  /**
   * Other sites whose team notes also show here, as origins, e.g. `['https://staging.example.com']`
   * on `http://localhost:5173`: a developer sees the testers' staging tickets on the same paths of
   * their local build. Each is read with its own tracker settings for the site.
   */
  teamFrom?: string[];
  /**
   * The path the app lives under on this site, e.g. `/agentic-ui` on GitHub Pages; none at the
   * root. Notes on linked sites line up by their path inside the app.
   */
  basePath?: string;
}

/** Where link groups are kept, in chrome.storage.sync. */
export const LINKS_KEY = 'agentic-ui:links';

/**
 * Sites that are the same app in different places, such as localhost, staging and production.
 * Every site in a group shows the others' notes from this browser and their tracker tickets.
 */
export interface LinkGroup {
  id: string;
  /** What the app is called, e.g. "Invoices". Optional. */
  name: string;
  /** Origins, in the order the user listed them. */
  sites: string[];
  /** The path the app lives under on a site, by origin, e.g. `/my-app` on GitHub Pages. Root when missing. */
  paths?: Record<string, string>;
}

/** The saved groups, tidied: origins only, no repeats, groups of two or more. */
export function storedGroups(value: unknown): LinkGroup[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((g: Partial<LinkGroup>, i) => {
    const sites = [...new Set((Array.isArray(g?.sites) ? g.sites : []).map((o) => originOf(String(o))).filter((o): o is string => !!o))];
    const paths = Object.fromEntries(Object.entries(g?.paths && typeof g.paths === 'object' ? g.paths : {})
      .map(([o, p]) => [originOf(o) ?? '', normBase(String(p))] as const).filter(([o, p]) => !!o && sites.includes(o) && !!p));
    return sites.length > 1 ? [{ id: typeof g.id === 'string' && g.id ? g.id : `group-${i}`, name: typeof g.name === 'string' ? g.name : '', sites, ...(Object.keys(paths).length ? { paths } : {}) }] : [];
  });
}

/**
 * Every link group: the saved ones, and links still kept the old way on a site (`teamFrom`),
 * each as a group of that site and the sites it listed.
 * `sync`: chrome.storage.sync's contents.
 */
export function linkGroups(sync: Record<string, unknown>): LinkGroup[] {
  const out = storedGroups(sync[LINKS_KEY]);
  for (const [k, v] of Object.entries(sync)) {
    if (!k.startsWith('site:')) continue;
    const o = k.slice(5);
    const from = ((v as SiteSettings | undefined)?.teamFrom ?? []).map((f) => originOf(f)).filter((f): f is string => !!f && f !== o);
    if (from.length) out.push({ id: `site:${o}`, name: '', sites: [o, ...new Set(from)] });
  }
  return out;
}

/** The sites linked to a site: the others in every group it's in. */
export function linkedOrigins(origin: string, sync: Record<string, unknown>): string[] {
  const out = new Set<string>();
  for (const g of linkGroups(sync)) if (g.sites.includes(origin)) g.sites.forEach((o) => out.add(o));
  out.delete(origin);
  return [...out];
}

/**
 * Merges groups that share a site, so each site is in one group: what the old per-site links
 * become on the Linked sites page.
 */
export function mergeGroups(groups: LinkGroup[]): LinkGroup[] {
  const out: LinkGroup[] = [];
  for (const g of groups) {
    const touching = out.filter((x) => x.sites.some((o) => g.sites.includes(o)));
    const into = touching[0] ?? { id: g.id, name: g.name, sites: [] };
    if (!touching.length) out.push(into);
    for (const x of touching.slice(1)) { into.sites.push(...x.sites); if (!into.name) into.name = x.name; if (x.paths) into.paths = { ...x.paths, ...into.paths }; out.splice(out.indexOf(x), 1); }
    into.sites = [...new Set([...into.sites, ...g.sites])];
    if (g.paths) into.paths = { ...g.paths, ...into.paths };
    if (!into.name) into.name = g.name;
  }
  return out;
}

/** The site's own origin, then the sites linked to it (see `linkedOrigins`). */
export function teamOrigins(origin: string, sync: Record<string, unknown>): string[] {
  return [origin, ...linkedOrigins(origin, sync)];
}

/** An app path as stored: `/agentic-ui`, or '' for the root. */
export function normBase(path: string | undefined): string {
  const p = (path ?? '').trim().replace(/[?#].*$/, '').replace(/\/+$/, '');
  return !p ? '' : p.startsWith('/') ? p : `/${p}`;
}

/** The path a site's app lives under ('' at the root): set on its link group, or on the site. */
export function siteBase(origin: string, sync: Record<string, unknown>): string {
  for (const g of storedGroups(sync[LINKS_KEY])) if (g.paths?.[origin]) return g.paths[origin]!;
  return normBase((sync[siteKey(origin)] as SiteSettings | undefined)?.basePath);
}

/** The app paths of a site and the sites linked to it, by origin. */
export function siteBases(origins: readonly string[], sync: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(origins.map((o) => [o, siteBase(o, sync)]));
}

/**
 * The same page of the app on another site, whose app may live under another path: staging's
 * `https://you.github.io/app/orders` is `http://localhost:5173/orders`.
 */
export function mapUrl(url: string, fromBase: string, toOrigin: string, toBase: string): string {
  try {
    const u = new URL(url);
    let path = u.pathname;
    if (fromBase && (path === fromBase || path.startsWith(`${fromBase}/`))) path = path.slice(fromBase.length) || '/';
    const out = (toBase + (path.startsWith('/') ? path : `/${path}`)).replace(/\/{2,}/g, '/');
    return toOrigin + out + u.search + u.hash;
  } catch { return url; }
}

/** `linkedOrigins`, reading the settings. */
export async function siteLinks(origin: string): Promise<string[]> {
  return linkedOrigins(origin, await chrome.storage.sync.get(null));
}

/** The same page on another site: the note's path and query at `origin`. */
export function onSite(url: string, origin: string): string {
  try { const u = new URL(url); return origin + u.pathname + u.search + u.hash; } catch { return url; }
}

export interface PairedBridge { port: number; token: string; project: string }

export const isLocal = (origin: string) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(origin);

/** In the order a site picks its destination from several old buttons. Matches connectors/index.ts. */
const OLD_DESTINATIONS = ['jira', 'azure-devops', 'linear', 'github', 'gitlab', 'slack'];

/** Site settings saved by older versions, in the current shape. Returns the same object when nothing changed. */
export function migrateSite(s: SiteSettings): SiteSettings {
  if (s.jiraProject === undefined && s.handlers === undefined) return s;
  const { jiraProject, handlers, ...rest } = s;
  let next: SiteSettings = rest;
  if (jiraProject !== undefined) {
    const jira = { ...rest.connectors?.jira };
    if (jiraProject && jira.project === undefined) jira.project = jiraProject;
    next = { ...next, connectors: { ...rest.connectors, jira } };
  }
  // Several buttons: the first tracker in button order, and the agent if it was on.
  if (handlers) {
    if (next.destination === undefined) next = { ...next, destination: OLD_DESTINATIONS.find((n) => handlers.includes(n)) ?? null };
    if (next.agent === undefined) next = { ...next, agent: handlers.includes('mcp') };
  }
  return next;
}

/** Host permission requests must run in the click's user gesture: call before any await. */
export function requestOrigins(origins: string[]): Promise<boolean> {
  return chrome.permissions.request({ origins }).catch(() => false);
}

/** Match patterns have no port: http://localhost/* covers every port. */
export function hostPattern(url: string): string {
  const u = new URL(url);
  return `${u.protocol}//${u.hostname}/*`;
}

/**
 * The main-world adapters the toolbar asks, in merge priority: each field of a note's
 * component comes from the first adapter that has it. Attributes come first so the
 * build plugin's data-component names beat a staging build's minified ones.
 */
export const ADAPTERS = ['attributes', 'react', 'vue', 'svelte', 'angular'];

/** Origin of a URL, or null for pages the extension can't run on. */
export function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null;
  } catch {
    return null;
  }
}

// ---- Messages (runtime.sendMessage) ----

export interface HelloReply {
  nonce: string;
  origin: string;
  site: SiteSettings;
  handlers: import('./connectors/types.js').ConnectorInfo[];
  /** The site has no destination: the toolbar links to the site's settings to pick one. */
  noDestination: boolean;
  /** Connectors that list the team's notes here: this site's trackers and those of the sites linked to it. */
  team: string[];
  /** Sites linked to this one, both ways: their notes in this browser show here too, as if made here. */
  linked: string[];
  /** The app path of this site and of each linked one, by origin ('' at the root). */
  bases: Record<string, string>;
  /** True after a click or the shortcut on this page: screenshots work. */
  canCapture: boolean;
  shortcut: string;
  /** A teammate's note to show once the team's notes load, by its key (e.g. SHOP-142): opened from the side panel. */
  openTeam?: string;
  /** With `openTeam`: send it to the site's coding agent once it's shown (the side panel's Send). */
  openTeamSend?: boolean;
  /** Opened from the side panel's "Show on page": the user's note to scroll to and open. */
  openNote?: string;
  /** Started by a click or the shortcut (not by loading the page): turn annotate mode on. */
  annotate: boolean;
  /** A flow being recorded in this tab, e.g. started before this page loaded. */
  flow: import('./flow/messages.js').FlowSession | null;
  /** A recording from this site that was stopped but not sent or discarded. */
  unsentFlow: import('./flow/store.js').FlowRecord | null;
  /** How many of the site's recordings weren't sent, `unsentFlow` included. */
  unsentCount?: number;
  /** A replay just made in the side panel's Replay tab: the toolbar comes up showing its form. */
  madeFlow?: import('./flow/store.js').FlowRecord;
  test: boolean;
}

export interface CaptureRequest {
  /** Outline around the selected element or area, in CSS pixels of the viewport. */
  outline: { x: number; y: number; width: number; height: number } | null;
  /**
   * One outline per element for a note on several elements, numbered as in the ticket; `outline` is
   * then the box around them all, for the callout and the crop.
   */
  outlines?: Array<{ x: number; y: number; width: number; height: number; n: number }>;
  /** Form fields to paint over, in CSS pixels. */
  masks: Array<{ x: number; y: number; width: number; height: number }>;
  viewport: { width: number; height: number };
  /** The comment, drawn in a callout next to the selection. */
  label?: string;
  /** The outline and callout colour, #rrggbb. */
  color?: string;
}

export type CaptureReply = { ok: true; screenshot: NonNullable<Annotation['screenshot']> } | { ok: false; reason: 'no-permission' | 'error'; message: string };

export type Request =
  | { type: 'hello' }
  | { type: 'capture'; req: CaptureRequest }
  | { type: 'available'; handler: string; origin: string }
  | { type: 'frames'; origin: string; frames: unknown[] }
  /** Runs one of a connector's `actions` in the service worker. */
  | { type: 'connector-action'; connector: string; action: string; origin: string; args?: Record<string, unknown> }
  | { type: 'open-options'; section?: string; origin?: string; tour?: boolean }
  /** Opens the side panel; with an origin, on a tab with that site's first draft selected. */
  | { type: 'open-sidepanel'; origin?: string; tab?: 'notes'; tour?: boolean }
  /** The tab's zoom level, e.g. 1.25. */
  | { type: 'zoom' }
  /** The export page, for one site or (without an origin) every site. */
  | { type: 'open-export'; origin?: string }
  | { type: 'sync-content-scripts' }
  /** Starts recording the sender's tab. The viewport sets the video size. */
  | { type: 'flow-start'; viewport: { width: number; height: number; dpr: number }; page: { url: string; title: string }; replay?: boolean }
  /** A batch of the replay's rrweb events from the recorded tab. */
  | { type: 'flow-replay'; events: unknown[] }
  /** The last minutes of the tab (Keep the last 3 minutes), in 30-second pieces. */
  | { type: 'kept'; batches: import('./flow/recorder.js').KeptBatch[]; page: { url: string; title: string } }
  | { type: 'kept-state'; state: import('./flow/recorder.js').KeptState; stats?: import('./flow/recorder.js').KeptStats }
  /** From the side panel: turns part of a tab's last minutes into a flow (a replay with no video). */
  | { type: 'kept-make'; tabId: number; from: number; to: number }
  | { type: 'flow-delete-unsent' }
  | { type: 'kept-clear' }
  | { type: 'tab-origin'; tabId: number }
  | { type: 'flow-stop' }
  /** Opens a recording's page, to watch or download it. */
  | { type: 'flow-open'; id: string }
  | { type: 'flow-delete'; id: string }
  /** The page's new problems while recording; answers with the counts so far. */
  | { type: 'flow-problems'; problems: import('./flow/messages.js').PageProblem[] }
  /** The recording's problems so far, for the toolbar's list. */
  | { type: 'flow-events' }
  /** From the offscreen recorder: it stopped on its own (time limit, tab closed). */
  | { type: 'flow-ended'; flow: import('./flow/store.js').FlowRecord }
  | { type: 'npm-toolbar' }
  | { type: 'toolbar-closed' }
  /**
   * From the side panel: show a teammate's note on its page. Switches to a tab already on that
   * page, else loads it, then turns the extension on there and opens the note's card.
   */
  | { type: 'open-team-note'; url: string; key: string; windowId?: number; send?: boolean; /** One of the user's own notes, by id, instead of a teammate's by key. */ note?: string }
  /** The team's rules and the model Improve would use on this site (ImproveSettings, or null). */
  | { type: 'improve-settings'; origin: string }
  /** Drafts a note's ticket fields with the model (ImproveDraft). */
  | { type: 'improve'; origin: string; note: Annotation; flowSteps?: string[]; clarified?: { question: string; answer: string } }
  /** Whether Chrome's built-in model is ready, for the settings page. */
  | { type: 'improve-status'; origin?: string }
  | { type: 'improve-test'; provider: 'anthropic' | 'openai' | 'gemini' | 'ollama'; apiKey?: string; ollamaUrl?: string }
  | { type: 'improve-agent'; action: 'status' | 'unpair' }
  | { type: 'improve-agent'; action: 'pair'; code: string };

/** What the background answers to 'open-team-note'. 'no-access': the page opened, but the extension can't turn on there by itself. */
export type OpenTeamNoteReply = { ok: true } | { ok: false; reason: 'no-access' | 'error'; message: string };

/** Port 'send': { handler, origin, batch } in; { type:'result', result } per note, then { type:'done', res }. */
export const SEND_PORT = 'send';

/**
 * A connector's settings: the default connection (saved settings and secrets), then each site in
 * order, so a later site wins. A site with its own connection (`ownConfig`) replaces it; others
 * lay their non-empty overrides on top. `handlerConfig(name, 'http://localhost:5173', 'https://staging.example.com')`
 * reads staging's tickets with staging's project, or the local site's when staging has none.
 */
export async function handlerConfig(name: string, ...origins: Array<string | undefined>): Promise<Record<string, unknown>> {
  const sites = origins.filter((o): o is string => !!o);
  const [plain, secret, site, siteSecrets] = await Promise.all([
    chrome.storage.sync.get(handlerKey(name)),
    chrome.storage.local.get(secretKey(name)),
    sites.length ? chrome.storage.sync.get(sites.map(siteKey)) : Promise.resolve({}),
    sites.length ? chrome.storage.local.get(sites.map((o) => siteSecretKey(o, name))) : Promise.resolve({}),
  ]);
  let config = { ...(plain[handlerKey(name)] as object | undefined), ...(secret[secretKey(name)] as object | undefined) } as Record<string, unknown>;
  for (const o of sites) {
    const raw = (site as Record<string, SiteSettings | undefined>)[siteKey(o)];
    const s = raw ? migrateSite(raw) : undefined;
    const own = s?.connectors?.[name] ?? {};
    if (s?.ownConfig?.includes(name)) {
      config = { ...own, ...((siteSecrets as Record<string, Record<string, unknown> | undefined>)[siteSecretKey(o, name)]) };
      continue;
    }
    for (const [k, v] of Object.entries(own)) {
      if (v !== undefined && v !== null && v !== '') config[k] = v;
    }
  }
  return config;
}

export async function siteSettings(origin: string): Promise<SiteSettings> {
  const r = await chrome.storage.sync.get(siteKey(origin));
  return migrateSite((r[siteKey(origin)] as SiteSettings | undefined) ?? {});
}

/** Where other agents get the bridge: `npx -y github:${PLUGIN_REPO} setup <agent>`. */
export const PLUGIN_REPO = 'AmrEidAbdelrahman/agentic-ui-plugin';
export const SETUP_COMMAND = `npx -y github:${PLUGIN_REPO} setup`;
/** The agents `setup` knows, as its argument and as shown. */
export const SETUP_AGENTS: ReadonlyArray<{ arg: string; label: string }> = [
  { arg: 'codex', label: 'Codex' }, { arg: 'grok', label: 'Grok Build' }, { arg: 'gemini', label: 'Gemini CLI' },
  { arg: 'cursor', label: 'Cursor' }, { arg: 'copilot', label: 'Copilot (VS Code)' },
];
/** Pairing a site, for agents other than Claude Code (which runs /agentic-ui:pair). */
export const PAIR_COMMAND = 'node ~/.agentic-ui/bin/bridge.mjs pair';

/** chrome.storage.local `agent:<origin>`: which coding agent the site's bridge talks to, for labels. */
export const agentKey = (origin: string) => `agent:${origin}`;
/** What the agent is called when none or several kinds are connected and none was seen before. */
export const DEFAULT_AGENT = 'Coding agent';

/**
 * The agent's name from the bridge's sessions: the one kind connected, "Coding agent" for
 * several kinds, or `last` when none is. Bridges before API 6 don't say, and only Claude Code
 * connected to those.
 */
export function agentFromSessions(sessions: ReadonlyArray<{ agent?: string; connected: boolean }>, last?: string): string {
  const kinds = new Set(sessions.filter((s) => s.connected).map((s) => s.agent || 'Claude Code'));
  if (kinds.size === 1) return [...kinds][0]!;
  if (kinds.size > 1) return DEFAULT_AGENT;
  return last || DEFAULT_AGENT;
}

/** The agent's name for a site, as last seen (the worker keeps it current). */
export async function agentName(origin: string): Promise<string> {
  const r = await chrome.storage.local.get(agentKey(origin));
  return (r[agentKey(origin)] as string | undefined) || DEFAULT_AGENT;
}

/** The agent in a sentence: "Sent the flow to Codex", or "to your coding agent" when it isn't known. */
export const agentPhrase = (name: string) => (name === DEFAULT_AGENT ? 'your coding agent' : name);

/** For "Claude is working", "Codex asks": Claude Code is just "Claude". */
export const agentShort = (name: string) => (name === 'Claude Code' ? 'Claude' : name);

export async function pairedBridge(origin: string): Promise<PairedBridge | null> {
  const r = await chrome.storage.local.get(bridgeKey(origin));
  return (r[bridgeKey(origin)] as PairedBridge | undefined) ?? null;
}

/** Sends a message to the service worker and unwraps its `{ ok, value | error }` reply. */
export async function send<T>(msg: Request): Promise<T> {
  const r = (await chrome.runtime.sendMessage(msg)) as { ok: boolean; value?: T; error?: string } | undefined;
  if (!r) throw new Error('The extension did not answer. Reload the page and try again.');
  if (!r.ok) throw new Error(r.error ?? 'unknown error');
  return r.value as T;
}

/** Runs a handler in the service worker over a port, reporting each note's result as it finishes. */
export function sendBatch(
  handler: string, origin: string, batch: Annotation[], onResult: (r: import('@agentic-ui/core').AnnotationResult) => void | Promise<void>,
): Promise<import('@agentic-ui/core').HandlerResult> {
  return new Promise((resolve) => {
    const port = chrome.runtime.connect({ name: SEND_PORT });
    let done = false;
    let chain = Promise.resolve();
    port.onMessage.addListener((m: { type: 'result'; result: import('@agentic-ui/core').AnnotationResult } | { type: 'done'; res: import('@agentic-ui/core').HandlerResult }) => {
      if (m.type === 'result') chain = chain.then(() => onResult(m.result));
      else { done = true; void chain.then(() => { port.disconnect(); resolve(m.res); }); }
    });
    port.onDisconnect.addListener(() => {
      if (!done) void chain.then(() => resolve({ ok: false, message: 'The extension stopped while sending. Notes already filed are saved; send again to finish the rest.' }));
    });
    port.postMessage({ handler, origin, batch });
  });
}

// ---- Details in tickets and reports ----

export type DetailKey =
  | 'browser' | 'display' | 'locale' | 'preferences' | 'network' | 'scroll'
  | 'requests' | 'errors' | 'performance' | 'journey'
  | 'context' | 'state' | 'accessibility' | 'image' | 'link' | 'font' | 'html'
  | 'query' | 'pageValues';

export interface DetailOption { key: DetailKey; title: string; example: string; help?: string; default: boolean }

/** The details a note can include, in the order the settings page shows them. */
export const DETAIL_GROUPS: Array<{ title: string; help: string; options: DetailOption[] }> = [
  {
    title: 'The tester\'s setup',
    help: 'Answers "which browser, which screen?" before anyone has to ask.',
    options: [
      { key: 'browser', title: 'Browser and operating system', example: 'Chrome 142 on macOS 15', default: true },
      { key: 'display', title: 'Zoom, window and screen size', example: 'zoom 125% · window 1280×800 · screen 1512×982 @2x · touch, portrait', default: true },
      { key: 'locale', title: 'Language and time zone', example: 'en-GB · Europe/London (UTC+0)', default: true },
      { key: 'preferences', title: 'Display and accessibility settings', example: 'dark mode, reduced motion', default: true },
      { key: 'network', title: 'Network', example: 'online · 4g · ~1.5 Mbps · 300 ms latency', default: true },
      { key: 'scroll', title: 'Where on the page', example: 'Scrolled 2340 px of 5100 (46%)', default: true },
    ],
  },
  {
    title: 'What went wrong on the page',
    help: 'What a developer would look for in the browser\'s developer tools.',
    options: [
      { key: 'requests', title: 'Failed requests', example: '/api/orders → 500 (fetch, 2 s ago)', help: 'Requests that returned an error. Addresses are kept without their query strings.', default: true },
      { key: 'errors', title: 'Errors on the page', example: 'TypeError: Cannot read properties of undefined (OrderRow.tsx:42), 5 s ago', help: 'Recorded from when the toolbar opens, or from page load on sites set to show pins without a click.', default: true },
      { key: 'performance', title: 'Page speed', example: 'loaded in 3.4 s · LCP 2.9 s (needs work) · layout shift 0.21 (needs work)', default: true },
      { key: 'journey', title: 'Pages before this one', example: '/cart → /checkout', help: 'Pages on the same site, while the toolbar is open, plus the page you came from.', default: true },
    ],
  },
  {
    title: 'About the element',
    help: 'Helps find the element and spot common problems.',
    options: [
      { key: 'context', title: 'Where it sits on the page', example: 'in Filters (form), under heading "Orders"', default: true },
      { key: 'state', title: 'Its state', example: 'disabled, expanded, text cut off', default: true },
      { key: 'accessibility', title: 'Accessibility', example: 'role button · name "Apply filters" · contrast 2.8:1 (fails AA, needs 4.5:1)', default: true },
      { key: 'image', title: 'Image size', example: 'shown 400×300 from a 1600×1200 file (4.0× larger than needed)', default: true },
      { key: 'link', title: 'Where links go', example: 'goes to /orders', default: true },
      { key: 'font', title: 'Font', example: 'Inter didn\'t load; a fallback font is shown', default: true },
      { key: 'html', title: 'HTML snippet', example: '<button class="btn" disabled>Apply filters</button>', help: 'It can contain text from the page. Form values are always left out.', default: false },
    ],
  },
  {
    title: 'From your app',
    help: 'Set up per site: edit the site on the Sites page.',
    options: [
      { key: 'query', title: 'URL parameters you choose to keep', example: 'tab=billing&variant=b', help: 'Only the parameters listed in the site\'s settings. Others are always dropped.', default: true },
      { key: 'pageValues', title: 'Values from the page', example: 'Role: admin · Experiment: new-checkout', help: 'Feature flags, experiments or the signed-in role, read where the site\'s settings say.', default: true },
    ],
  },
];

export type DetailSettings = Record<DetailKey, boolean>;

export const DEFAULT_DETAILS = Object.fromEntries(DETAIL_GROUPS.flatMap((g) => g.options.map((o) => [o.key, o.default]))) as DetailSettings;

export async function detailSettings(): Promise<DetailSettings> {
  const saved = (await chrome.storage.sync.get(DETAILS_KEY))[DETAILS_KEY] as Partial<DetailSettings> | undefined;
  return { ...DEFAULT_DETAILS, ...saved };
}

/** `Label = window.path` or `Label = meta name` lines from the site's settings. */
export function parsePageValues(text: string | undefined): Array<{ label: string; kind: 'global' | 'meta'; value: string }> {
  const out: Array<{ label: string; kind: 'global' | 'meta'; value: string }> = [];
  for (const line of (text ?? '').split('\n')) {
    const m = /^\s*([^=]+?)\s*=\s*(?:(window\.)([\w$.]+)|meta\s+([\w:.-]+))\s*$/.exec(line);
    if (!m) continue;
    out.push(m[2] ? { label: m[1]!, kind: 'global', value: m[3]! } : { label: m[1]!, kind: 'meta', value: m[4]! });
  }
  return out.slice(0, 20);
}

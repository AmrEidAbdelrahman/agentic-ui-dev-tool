// The side panel, in four tabs:
//   Notes     every note by site, numbered like its pin, with send buttons and, folded
//             under them, the site's activity (added, copied, filed, sent, replied to);
//             below, everything the selected note carries (screenshot, element, details).
//   Team      teammates' open notes from Jira / Azure DevOps, by site, to pick or release.
//   Replay    the last 3 minutes kept for the active tab (replay-tab.ts), to make a replay from.
//   Agent        the paired project's coding agent sessions, live (claude-tab.ts); named after the agent.

import {
  applyResult, detailLines, filedLinks, filedToDelete, filedUnlinked, isUnsent, toMarkdown,
  type Annotation, type AnnotationResult, type ElementInfo, type HandlerResult, type TeamAction, type TeamActionResult, type TeamNote,
} from '@agentic-ui/core';
import { linkLabel, unfileWords } from '@agentic-ui/toolbar';
import { CONNECTORS, connectedDestinations, connector, siteConnectors, teamConnectors, type Connector } from './connectors/index.js';
import { CLAUDE_CSS, claudeTab } from './claude-tab.js';
import { REPLAY_CSS, replayTab } from './replay-tab.js';
import {
  agentKey, agentPhrase, agentShort, ANNOTATIONS_KEY, annotationsKey, linkGroups, linkedOrigins, DEFAULT_AGENT, hostPattern, mapUrl, migrateSite, originOf, siteBase, PANEL_REQUEST_KEY, send, sendBatch, siteKey,
  type OpenTeamNoteReply, type SiteSettings,
} from './shared.js';
import { clear, h, injectCss } from './ui.js';
import { offerPageTour, panelTourSteps, runPageTour, tourButton } from './tours.js';

injectCss();
document.head.append(h('style', {}, /* css */ `
:root { --ok-soft: color-mix(in srgb, var(--ok) 12%, transparent); --pending-soft: color-mix(in srgb, var(--pending) 16%, transparent); }
body { background: var(--surface); }
.top {
  position: sticky; top: 0; z-index: 2; display: flex; align-items: center; gap: 6px; padding: 10px 12px;
  background: var(--surface); border-bottom: 1px solid var(--line);
}
.brand { display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 14px; margin-right: auto; white-space: nowrap; }
.brand .logo { width: 14px; height: 14px; border-radius: 7px 7px 7px 2px; background: var(--accent); flex: none; }
.tabs { display: flex; gap: 2px; }
.tab { border: 0; background: transparent; color: var(--muted); font: inherit; font-weight: 500; padding: 5px 9px; border-radius: 8px; cursor: pointer; white-space: nowrap; }
@media (max-width: 440px) { .brand-name { display: none; } .tab { padding: 5px 7px; } }
.tab:hover { color: var(--fg); background: var(--raised); }
.tab[aria-selected="true"] { color: var(--accent); background: var(--accent-soft); }
.gear { width: 28px; height: 28px; padding: 0; display: grid; place-items: center; border: 0; border-radius: 8px; background: transparent; color: var(--muted); cursor: pointer; }
.gear:hover { background: var(--raised); color: var(--fg); }
main { padding: 4px 12px 24px; }
.filter { display: flex; align-items: center; gap: 8px; margin: 10px 2px 0; }
.filter label { color: var(--muted); font-size: 12px; font-weight: 500; }
.filter select { flex: 1; min-width: 0; min-height: 30px; padding: 4px 8px; }
.label { margin: 14px 2px 8px; font-size: 11px; font-weight: 600; letter-spacing: 0.07em; text-transform: uppercase; color: var(--muted); display: flex; gap: 8px; align-items: center; }
.label .host { text-transform: none; letter-spacing: 0; color: var(--fg); font-weight: 600; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.list { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
.note {
  width: 100%; display: grid; grid-template-columns: 22px minmax(0, 1fr); gap: 10px; align-items: start; text-align: left;
  padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); color: inherit; font: inherit; cursor: pointer;
}
.note:hover { border-color: var(--line-strong); }
.note-item { position: relative; }
.note-item .note { padding-right: 40px; }
.locate { position: absolute; top: 7px; right: 7px; z-index: 1; width: 28px; height: 28px; display: grid; place-items: center; border: 0; border-radius: 7px;
  background: transparent; color: var(--muted); cursor: pointer; }
.locate:hover { background: var(--accent-soft); color: var(--accent); }
.locate:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.note[aria-pressed="true"] { border-color: var(--accent); background: var(--accent-soft); }
.num { width: 22px; height: 22px; border-radius: 6px; display: grid; place-items: center; background: var(--accent); color: var(--accent-fg); font: 700 11px/1 var(--mono); }
.num.s-resolved { background: var(--ok); } .num.s-pending { background: var(--pending); } .num.s-dismissed { background: var(--faint); }
.note .text { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; line-height: 1.45; }
.note .meta { display: flex; align-items: center; gap: 8px; margin-top: 6px; min-width: 0; }
.note .sel { font: 11.5px var(--mono); color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.chip { display: inline-flex; align-items: center; gap: 6px; flex: none; height: 22px; padding: 0 9px; border-radius: 999px; font-size: 11.5px; font-weight: 600; border: 1px solid transparent; white-space: nowrap; }
.chip::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.chip.draft { color: var(--accent); background: var(--surface); border-color: color-mix(in srgb, var(--accent) 35%, transparent); }
.chip.filed, .chip.resolved { color: var(--ok); background: var(--ok-soft); border-color: color-mix(in srgb, var(--ok) 30%, transparent); }
.chip.pending, .chip.acknowledged { color: var(--warn); background: var(--pending-soft); }
.chip.asking { color: #1a1206; background: var(--pending); }
.answer-row { display: flex; gap: 6px; margin-top: 12px; }
.answer-row input { flex: 1; min-width: 0; }
.chip.dismissed { color: var(--muted); background: var(--raised); }
.chip a { color: inherit; text-decoration: none; }
.chip a:hover { text-decoration: underline; }
.send { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 10px; }
.result { margin: 8px 2px 0; }
hr { border: 0; border-top: 1px solid var(--line); margin: 18px 0 0; }
.shot { margin: 0; border: 1px solid var(--line); border-radius: 10px; overflow: hidden; background: var(--raised); }
.shot img { display: block; width: 100%; height: auto; }
.shot figcaption { display: flex; justify-content: space-between; gap: 8px; padding: 7px 10px; font-size: 11.5px; color: var(--muted); border-top: 1px solid var(--line); background: var(--surface); }
.shot figcaption span:first-child { font-family: var(--mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.noshot { padding: 18px; text-align: center; color: var(--faint); border: 1px dashed var(--line-strong); border-radius: 10px; }
.kv { display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 9px 12px; margin: 14px 2px 0; }
.kv dt { color: var(--muted); }
.kv dd { margin: 0; overflow-wrap: anywhere; min-width: 0; }
.kv dd.quiet { color: var(--muted); }
.kv code { font-size: 11.5px; }
.kv textarea { min-height: 60px; }
.actions { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-top: 14px; }
.confirm { margin-top: 12px; padding: 10px 12px; border-radius: 10px; background: color-mix(in srgb, var(--danger) 9%, transparent); border: 1px solid color-mix(in srgb, var(--danger) 35%, transparent); }
.confirm p { margin: 0; font-size: 13px; line-height: 1.5; }
.confirm .actions { margin-top: 10px; }
.btn.danger-solid { color: #fff; background: var(--danger); border-color: transparent; }
.activity { margin: 12px 2px 4px; border-top: 1px solid var(--line); padding-top: 8px; }
.activity > summary { cursor: pointer; display: flex; align-items: center; gap: 8px; font-size: 11px; font-weight: 600; letter-spacing: 0.07em; text-transform: uppercase; color: var(--muted); padding: 4px 0; list-style: none; }
.activity > summary::-webkit-details-marker { display: none; }
.activity > summary::before { content: ''; width: 6px; height: 6px; border-right: 1.5px solid currentColor; border-bottom: 1.5px solid currentColor; transform: rotate(-45deg); transition: transform 0.15s; margin: 0 2px; }
.activity[open] > summary::before { transform: rotate(45deg); }
@media (prefers-reduced-motion: reduce) { .activity > summary::before { transition: none; } }
.activity > summary .count { font-weight: 500; letter-spacing: 0; text-transform: none; color: var(--faint); }
.activity > summary:focus-visible { outline: 2px solid var(--accent); border-radius: 4px; }
.events { display: grid; gap: 0; margin: 0; padding: 0; list-style: none; }
.event { display: grid; grid-template-columns: 22px minmax(0, 1fr) auto; gap: 10px; padding: 9px 2px; border-bottom: 1px solid var(--line); align-items: start; }
.event:last-child { border-bottom: 0; }
.event .what { overflow-wrap: anywhere; }
.event .what .quote { color: var(--muted); display: block; font-size: 12px; margin-top: 2px; }
.event time { color: var(--faint); font-size: 11.5px; white-space: nowrap; }
.empty { text-align: center; color: var(--muted); padding: 40px 10px; }
.team-note { display: grid; gap: 6px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); }
.team-note.mine { border-color: var(--accent); }
.team-note .text { display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; line-height: 1.45; }
.team-note .meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; color: var(--muted); font-size: 12px; }
.team-note .meta a { color: inherit; }
.team-note .meta .key { font: 600 11.5px var(--mono); color: var(--fg); }
.team-note .who.free { color: var(--ok); font-weight: 600; }
.team-note .who.mine { color: var(--accent); font-weight: 600; }
.team-note .row { display: flex; gap: 6px; align-items: center; }
.team-note.review { border-color: #f59e0b; }
.team-note .who.review { color: #b45309; font-weight: 600; }
@media (prefers-color-scheme: dark) { .team-note .who.review { color: #fbbf24; } }
.team-note .team-reason, .deploy textarea { width: 100%; box-sizing: border-box; font: inherit; padding: 6px 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--bg, transparent); color: inherit; resize: vertical; }
.deploy { margin: 0 0 12px; padding: 10px 12px; border: 1px solid #f59e0b; border-radius: 12px; background: color-mix(in srgb, #f59e0b 7%, transparent); }
.deploy summary { cursor: pointer; font-weight: 600; }
.deploy .help { margin: 6px 0; color: var(--muted); font-size: 12px; line-height: 1.45; }
.deploy-list { list-style: none; margin: 6px 0; padding: 0; display: grid; gap: 4px; }
.deploy-list label { display: flex; gap: 8px; align-items: baseline; font-size: 12.5px; cursor: pointer; }
.deploy-list b { font: 600 11.5px var(--mono); flex: none; }
.deploy-list .status-name { color: var(--muted); flex: none; }
.deploy-list .text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.deploy .row { display: flex; gap: 6px; align-items: center; }
.thread { display: grid; gap: 6px; max-height: 260px; overflow-y: auto; }
.thread .msg { display: grid; gap: 2px; padding: 6px 9px; border-radius: 9px; white-space: pre-wrap; overflow-wrap: anywhere; }
.thread .msg.agent { background: var(--accent-soft); }
.thread .msg.developer { background: var(--raised); }
.thread .who { font-size: 11px; font-weight: 600; color: var(--muted); }
/* Room under the last row for the tour button in the corner. */
#panel { padding-bottom: 64px; }
${CLAUDE_CSS}
${REPLAY_CSS}
`));

// ---- State ----

type Tab = 'notes' | 'team' | 'replay' | 'claude';
const TAB_LABELS: Record<Tab, string> = { notes: 'Notes', team: 'Team', replay: 'Replay', claude: DEFAULT_AGENT };
/** A tab that's still there: a remembered or requested one may be from before (Export and Activity were tabs). */
const isTab = (t: unknown): t is Tab => typeof t === 'string' && t in TAB_LABELS;

/** Each site's coding agent, e.g. "Codex", as the service worker last saw it (`agent:<origin>`). */
const agents = new Map<string, string>();
async function loadAgents(origins: Iterable<string>): Promise<void> {
  const keys = [...new Set(origins)].filter(Boolean).map(agentKey);
  if (!keys.length) return;
  const got = await chrome.storage.local.get(keys);
  for (const k of keys) { const v = got[k] as string | undefined; if (v) agents.set(k.slice('agent:'.length), v); }
}
const agentFor = (origin: string) => agents.get(origin) ?? DEFAULT_AGENT;
/** "Codex", "Claude", or "The agent" when it isn't known. */
const whoFor = (origin: string) => { const n = agentFor(origin); return n === DEFAULT_AGENT ? 'The agent' : agentShort(n); };
const noteOrigin = (a: Annotation) => { try { return new URL(a.page.url).origin; } catch { return ''; } };
/** The agent tab is named after the chosen site's agent, or the one agent every paired site uses. */
function agentTabLabel(): string {
  if (siteFilter) return agentFor(siteFilter);
  const kinds = new Set(agents.values());
  return kinds.size === 1 ? [...kinds][0]! : DEFAULT_AGENT;
}
type Sites = Map<string, { notes: Annotation[]; settings: SiteSettings }>;
const TAB_KEY = 'agentic-ui:panel-tab';
let tab: Tab = (() => { try { const t = localStorage.getItem(TAB_KEY); return isTab(t) ? t : 'notes'; } catch { return 'notes'; } })();
/** The site whose notes the tabs show; '' for every site. Remembered across openings. */
const SITE_KEY = 'agentic-ui:panel-site';
let siteFilter = (() => { try { return localStorage.getItem(SITE_KEY) ?? ''; } catch { return ''; } })();
function setSiteFilter(origin: string): void {
  siteFilter = origin;
  try { localStorage.setItem(SITE_KEY, origin); } catch { /* fine */ }
}
/** The note shown under "What note N carries", as origin + id. */
let selected: { origin: string; id: string } | null = null;
const messages = new Map<string, { text: string; error: boolean }>();
/** The note whose delete is being confirmed, as origin|id, and whether its records are being deleted. */
let confirming: { key: string; busy: boolean } | null = null;
/** Text typed in a note's answer or follow-up box, by origin, note, connector and action. */
const drafts = new Map<string, string>();
/** A redraw was skipped while the user typed. */
let deferred = false;
const busy = new Set<string>();

/** Destinations with complete settings, from the last load: a site with no pick uses the only one. */
let connected: string[] = [];

async function load(): Promise<Sites> {
  const [local, sync, dests] = await Promise.all([chrome.storage.local.get(null), chrome.storage.sync.get(null), connectedDestinations()]);
  connected = dests;
  const sites: Sites = new Map();
  for (const [k, v] of Object.entries(local)) {
    const m = ANNOTATIONS_KEY.exec(k);
    if (!m || !Array.isArray(v) || v.length === 0) continue;
    sites.set(m[1]!, { notes: v as Annotation[], settings: migrateSite((sync[siteKey(m[1]!)] as SiteSettings | undefined) ?? {}) });
  }
  return sites;
}

// Writes go one at a time, each on the latest stored list, so results from a batch never overwrite each other.
let writes = Promise.resolve();
function update(origin: string, fn: (list: Annotation[]) => Annotation[]): Promise<void> {
  writes = writes.then(async () => {
    const key = annotationsKey(origin);
    const list = ((await chrome.storage.local.get(key))[key] as Annotation[] | undefined) ?? [];
    await chrome.storage.local.set({ [key]: fn(list) });
  });
  return writes;
}

// ---- Describing a note ----

const host = (origin: string) => origin.replace(/^https?:\/\//, '');
const primary = (a: Annotation): ElementInfo | undefined => (a.target.kind === 'text' ? a.target.element : a.target.elements[0]);

function selectorOf(a: Annotation): string {
  const t = a.target;
  if (t.kind === 'area') return `Area · ${t.elements.length + (t.omitted ?? 0)} elements`;
  const el = primary(a);
  return el ? `${el.shadowHost ? `${el.shadowHost} >>> ` : ''}${el.selector}` : '';
}

function path(a: Annotation): string {
  try { return new URL(a.page.url).pathname; } catch { return a.page.url; }
}

/** The chip on a note: filed in a tracker, sent to an agent and what it did, or a draft. */
function chip(a: Annotation): HTMLElement {
  const links = Object.values(filedLinks(a));
  if (links.length) {
    // One text run, so the chip's gap doesn't split "Filed as" from the key.
    return h('span', { class: 'chip filed' }, h('span', {}, 'Filed as ',
      ...links.flatMap((url, i) => [i ? ', ' : '', h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, linkLabel(url))])));
  }
  const posted = filedUnlinked(a);
  if (posted.length && a.status === 'draft') return h('span', { class: 'chip filed' }, `Posted to ${posted.map((n) => connector(n)?.title ?? n).join(', ')}`);
  if (a.ask) return h('span', { class: 'chip asking' }, a.ask.kind === 'permission' ? 'Needs your OK' : 'Needs your answer');
  const who = whoFor(noteOrigin(a));
  const label: Record<Annotation['status'], string> = { draft: 'Draft', pending: `Sent to ${who === 'The agent' ? 'the agent' : who}`, acknowledged: `${who} is working`, resolved: 'Resolved', dismissed: 'Dismissed' };
  return h('span', { class: `chip ${a.status}` }, label[a.status]);
}

/** "Label: value" lines as label and value; lines without a label go under `fallback`. */
const split = (line: string, fallback: string): [string, string] => {
  const i = line.indexOf(': ');
  return i > 0 && i < 28 ? [line.slice(0, i), line.slice(i + 2)] : [fallback, line];
};

// ---- Sending ----

async function sendSite(origin: string, c: Connector, notes: Annotation[]): Promise<void> {
  const tag = `${origin}|${c.name}`;
  busy.add(tag);
  messages.delete(origin);
  void render();
  try {
    const apply = (r: AnnotationResult) => update(origin, (list) => list.map((a) => (a.id === r.id ? applyResult(a, c, r) : a)));
    // Page connectors (the clipboard) send here; the others in the service worker.
    const res: HandlerResult = c.runs === 'page'
      ? await c.create!(origin).send(notes, { toMarkdown, onResult: apply })
      : await sendBatch(c.name, origin, notes, apply);
    if (!res.results && res.ok) for (const d of notes) await apply({ id: d.id, ok: true });
    messages.set(origin, { text: res.message ?? (res.ok ? 'Sent.' : 'Sending failed.'), error: !res.ok });
    if (res.fix === 'settings') void send({ type: 'open-options', section: `handler-${c.name}` });
  } catch (err) {
    messages.set(origin, { text: err instanceof Error ? err.message : String(err), error: true });
  } finally {
    busy.delete(tag);
    void render();
  }
}

// ---- Notes tab ----

function noteRow(origin: string, a: Annotation, n: number): HTMLElement {
  const on = selected?.origin === origin && selected.id === a.id;
  // Every note, done or not, can be found on its page from the list.
  const go = h('button', {
    class: 'locate', type: 'button', 'data-action': 'locate', title: 'Show on page: scroll to its element and open the note',
    'aria-label': `Show note ${n} on its page`, onclick: () => showOnPage(origin, a),
  });
  go.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.2"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>';
  return h('li', { class: 'note-item' }, go, h('button', {
    class: 'note', type: 'button', 'aria-pressed': String(on), 'data-id': a.id,
    onclick: () => { selected = { origin, id: a.id }; void render(); },
  },
  h('span', { class: `num s-${a.status}` }, n),
  h('span', {},
    h('span', { class: 'text' }, a.comment),
    h('span', { class: 'meta' }, chip(a), h('span', { class: 'sel', title: selectorOf(a) }, selectorOf(a))))));
}

/**
 * Shows one of the user's notes where it was made: the tab already on its page, or the page
 * loaded in this window, scrolled to the element with the note's card open.
 */
function showOnPage(origin: string, a: Annotation): void {
  // Its page in full: the path, plus the URL parameters the site keeps and the hash route, which tell pages apart.
  let url = origin;
  try {
    const u = new URL(a.page.url);
    if (u.origin === origin) {
      for (const [k, v] of Object.entries(a.details?.query ?? {})) u.searchParams.set(k, v);
      if (a.page.hashRoute) u.hash = a.page.hashRoute;
      url = u.href;
    }
  } catch { /* the site's home page */ }
  // Chrome only asks for access on a click, so ask now: the extension can then turn itself on there.
  const access = chrome.permissions.request({ origins: [hostPattern(origin)] }).catch(() => false);
  void (async () => {
    await access;
    const windowId = (await chrome.windows.getCurrent().catch(() => undefined))?.id;
    const r = await send<OpenTeamNoteReply>({ type: 'open-team-note', url, key: '', note: a.id, ...(windowId !== undefined ? { windowId } : {}) })
      .catch((err: unknown) => ({ ok: false as const, reason: 'error' as const, message: err instanceof Error ? err.message : String(err) }));
    if (!r.ok) { messages.set(origin, { text: r.message, error: r.reason === 'error' }); void render(); }
  })();
}

/** Everything the selected note carries, as the destinations receive it. */
function noteDetail(origin: string, a: Annotation, n: number, all: Annotation[]): HTMLElement[] {
  const out: HTMLElement[] = [h('hr'), h('div', { class: 'label' }, `What note ${n} carries`)];
  const draft = isUnsent(a);
  // Connectors that would delete what this note was filed as (its Jira issue), if the user agrees.
  const plan = CONNECTORS.filter((x) => x.unfile && filedToDelete([a], all, x.name).length > 0);
  const removeNote = () => { selected = null; confirming = null; void update(origin, (list) => list.filter((x) => x.id !== a.id)); };

  if (a.screenshot?.dataUrl) {
    const caption = h('span', {}, 'screenshot');
    const img = h('img', { src: a.screenshot.dataUrl, alt: `Screenshot for note ${n}, the noted element outlined` });
    img.addEventListener('load', () => {
      const ext = /^data:image\/(\w+)/.exec(a.screenshot!.dataUrl)?.[1]?.replace('jpeg', 'jpg') ?? 'png';
      const { width, height } = a.page.viewport;
      const scale = width ? Math.round((img.naturalWidth / width) * 2) / 2 : 1;
      caption.textContent = `screenshot.${ext} · ${width}×${height} @${scale}x`;
    });
    out.push(h('figure', { class: 'shot' }, img, h('figcaption', {}, caption, h('span', {}, 'Inputs masked'))));
  } else {
    out.push(h('div', { class: 'noshot' }, 'No screenshot'));
  }

  const rows: Array<[string, Node | string, boolean?]> = [];
  if (draft) {
    const box = h('textarea', { 'aria-label': 'Comment', value: a.comment });
    box.addEventListener('change', () => {
      const text = box.value.trim();
      if (text && text !== a.comment) void update(origin, (list) => list.map((x) => (x.id === a.id ? { ...x, comment: text } : x)));
    });
    rows.push(['Comment', box]);
  } else {
    rows.push(['Comment', a.comment]);
  }
  rows.push(['Status', chip(a)]);
  if (a.thread?.length) {
    rows.push(['Conversation', h('div', { class: 'thread' }, ...a.thread.map((m) => h('div', { class: `msg ${m.from}` },
      h('span', { class: 'who' }, m.from === 'agent' ? whoFor(noteOrigin(a)) : 'You', ' · ', new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })),
      h('span', {}, m.text))))]);
  } else if (a.reply) {
    rows.push(['Reply', a.reply]);
  }
  rows.push(['Page', h('span', {}, a.page.title ? `${a.page.title} · ` : '', h('a', { href: a.page.url, target: '_blank', rel: 'noopener noreferrer' }, path(a)), a.page.route ? ` (${a.page.route})` : '')]);
  if (a.target.kind === 'text') rows.push(['Text', `“${a.target.text}”`]);
  rows.push(['Element', h('code', {}, selectorOf(a))]);
  const el = primary(a);
  const c = el?.component;
  if (c) {
    const where = c.source ?? c.callSite;
    rows.push(['Component', h('span', {}, c.hierarchy.join(' › ') || c.name, where ? h('code', { style: 'display:block;margin-top:2px' }, `${where.file}${where.line ? `:${where.line}` : ''}`) : '')]);
  } else {
    rows.push(['Component', 'Not on this build. Anchors find the code.', true]);
  }
  if (el) {
    const an = el.anchors;
    const anchors = [an.testId && `data-testid="${an.testId}"`, an.ariaLabel && `aria-label="${an.ariaLabel}"`, an.role && `role="${an.role}"`, an.text && `text "${an.text.slice(0, 60)}"`].filter(Boolean) as string[];
    if (anchors.length) rows.push(['Anchors', h('span', {}, ...anchors.map((x, i) => h('code', { style: `display:inline-block;margin:${i ? '3px' : '0'} 4px 0 0` }, x)))]);
  }
  if (a.build?.env || a.build?.commit) rows.push(['Build', [a.build.env, a.build.commit].filter(Boolean).join(' · ')]);
  // What connectors add (an assignee), then the details chosen in settings.
  const extras = CONNECTORS.map((x) => ({ c: x, d: x.describe?.(a) ?? {} }));
  for (const line of extras.flatMap(({ d }) => d.info ?? [])) { const [k, v] = split(line, 'Info'); rows.push([k, v]); }
  for (const line of detailLines(a.details)) { const [k, v] = split(line, 'Detail'); rows.push([k, v]); }
  rows.push(['Created', new Date(a.createdAt).toLocaleString()]);

  out.push(h('dl', { class: 'kv' }, ...rows.flatMap(([k, v, quiet]) => [h('dt', {}, k), h('dd', quiet ? { class: 'quiet' } : {}, v)])));

  const run = async (x: Connector, action: string, args: Record<string, unknown>) => {
    const r = await send<{ ok: boolean; message?: string }>({ type: 'connector-action', connector: x.name, action, origin, args: { id: a.id, ...args } })
      .catch((e: Error) => ({ ok: false, message: e.message }));
    messages.set(origin, { text: r.message ?? (r.ok ? 'Done.' : 'Failed.'), error: !r.ok });
    void render();
  };
  for (const { c: x, d } of extras) {
    if (!d.input) continue;
    const { action, button, label, placeholder } = d.input;
    // What's typed survives redraws (a reply arriving, another note changing).
    const key = `${origin}|${a.id}|${x.name}|${action}`;
    const box = h('input', { type: 'text', 'aria-label': label, placeholder: placeholder ?? '', value: drafts.get(key) ?? '' });
    const submit = () => {
      const text = box.value.trim();
      if (!text) return;
      drafts.delete(key);
      box.value = '';
      void run(x, action, { text });
    };
    const go = h('button', { class: 'btn sm primary', disabled: !box.value.trim(), onclick: submit }, button);
    box.addEventListener('input', () => { if (box.value) drafts.set(key, box.value); else drafts.delete(key); });
    box.addEventListener('input', () => { go.disabled = !box.value.trim(); });
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    out.push(h('div', { class: 'answer-row' }, box, go));
  }

  out.push(h('div', { class: 'actions' },
    h('button', { class: 'btn sm', 'data-action': 'show-on-page', title: 'Open its page, scroll to the element and open the note', onclick: () => showOnPage(origin, a) }, 'Show on page'),
    ...extras.flatMap(({ c: x, d }) => (d.actions ?? []).map((act) => h('button', {
      class: 'btn sm', onclick: () => void run(x, act.action, act.args ?? {}),
    }, act.label))),
    draft && a.screenshot ? h('button', {
      class: 'btn sm ghost', onclick: () => void update(origin, (list) => list.map((x) => (x.id === a.id ? { ...x, screenshot: undefined, moreScreenshots: undefined } : x))),
    }, a.moreScreenshots?.length ? 'Remove screenshots' : 'Remove screenshot') : null,
    confirming?.key === `${origin}|${a.id}` ? null : h('button', {
      class: 'btn sm ghost danger', onclick: () => {
        if (plan.length) { confirming = { key: `${origin}|${a.id}`, busy: false }; void render(); return; }
        const kept = Object.values(filedLinks(a)).map(linkLabel);
        if (kept.length) messages.set(origin, { text: `Deleted the note. ${kept.join(', ')} stays: it ${a.flow ? 'holds the recorded flow' : 'holds other notes too'}.`, error: false });
        removeNote();
      },
    }, 'Delete note'),
  ));
  if (confirming?.key === `${origin}|${a.id}`) out.push(confirmDelete(origin, a, plan, removeNote));
  return out;
}

/** "Also delete SHOP-142 in Jira?" (or "close #12 in GitHub") under a filed note's buttons. */
function confirmDelete(origin: string, a: Annotation, plan: Connector[], removeNote: () => void): HTMLElement {
  const records = plan.map((x) => linkLabel(filedLinks(a)[x.name]!));
  const where = plan.map((x) => x.title).join(' and ');
  const words = unfileWords(plan.map((x, i) => ({ where: x.title, records: [records[i]!], closes: !!x.unfile!.closes, noun: x.unfile!.noun })));
  const busyNow = confirming?.busy ?? false;
  const both = h('button', {
    class: 'btn sm danger-solid', disabled: busyNow,
    onclick: async () => {
      confirming = { key: `${origin}|${a.id}`, busy: true };
      void render();
      const errors: string[] = [];
      const done: string[] = [];
      for (const x of plan) {
        const r = await send<HandlerResult>({ type: 'connector-action', connector: x.name, action: x.unfile!.action, origin, args: { ids: [a.id] } })
          .catch((e: Error) => ({ ok: false, message: e.message }) as HandlerResult);
        (r.ok ? done : errors).push(r.message ?? (r.ok ? 'Deleted.' : 'Failed.'));
      }
      if (errors.length) {
        confirming = { key: `${origin}|${a.id}`, busy: false };
        messages.set(origin, { text: `${errors.join(' ')} The note was kept.`, error: true });
        void render();
        return;
      }
      messages.set(origin, { text: done.join(' '), error: false });
      removeNote();
    },
  }, busyNow ? 'Deleting…' : words.both);
  return h('div', { class: 'confirm', role: 'alertdialog', 'aria-label': 'Delete note' },
    h('p', {}, h('strong', {}, words.question), words.detail),
    h('div', { class: 'actions' },
      both,
      h('button', {
        class: 'btn sm ghost', disabled: busyNow,
        onclick: () => { messages.set(origin, { text: `Deleted the note. ${records.join(', ')} stays in ${where}.`, error: false }); removeNote(); },
      }, words.keep),
      h('button', { class: 'btn sm ghost', disabled: busyNow, onclick: () => { confirming = null; void render(); } }, 'Cancel')));
}

function notesTab(sites: Sites): HTMLElement[] {
  const out: HTMLElement[] = [];
  // Keep the selection valid: else the first draft, else the first note.
  const all = [...sites].flatMap(([origin, s]) => s.notes.map((a) => ({ origin, a })));
  if (!selected || !all.some(({ origin, a }) => origin === selected!.origin && a.id === selected!.id)) {
    const first = all.find(({ a }) => isUnsent(a)) ?? all[0];
    selected = first ? { origin: first.origin, id: first.a.id } : null;
  }
  const many = sites.size > 1;
  for (const [origin, { notes, settings }] of sites) {
    const drafts = notes.filter((a) => isUnsent(a)).length;
    out.push(h('div', { class: 'label' },
      many ? h('span', { class: 'host', title: origin }, host(origin)) : null,
      settings.env ? h('span', { class: `badge env-${settings.env}` }, settings.env) : null,
      h('span', {}, drafts ? `${drafts} draft${drafts === 1 ? '' : 's'} ready to send` : 'Nothing left to send')));
    out.push(h('ol', { class: 'list' }, ...notes.map((a, i) => noteRow(origin, a, i + 1))));
    // Each destination takes the notes it hasn't had: a note filed in one tracker can go to another.
    const buttons = siteConnectors(origin, settings, connected)
      .map((c) => ({ c, pending: notes.filter((a) => isUnsent(a, c)) }))
      .filter(({ pending }) => pending.length > 0)
      .map(({ c, pending }) => {
        const sending = busy.has(`${origin}|${c.name}`);
        return h('button', {
          class: `btn sm${c.runs === 'worker' ? ' primary' : ''}`, disabled: sending, 'data-handler': c.name,
          onclick: () => void sendSite(origin, c, pending),
        }, sending ? 'Sending…' : `${c.name === 'mcp' ? `Send to ${agentPhrase(agentFor(origin)).replace(/^your /, '')}` : c.label} (${pending.length})`);
      });
    if (buttons.length) out.push(h('div', { class: 'send' }, ...buttons));
    const msg = messages.get(origin);
    if (msg) out.push(h('div', { class: `result status ${msg.error ? 'error' : 'ok'}`, role: 'status' }, msg.text));
    out.push(siteActivity(origin, notes));
  }
  if (selected) {
    const s = sites.get(selected.origin)!;
    const i = s.notes.findIndex((a) => a.id === selected!.id);
    out.push(...noteDetail(selected.origin, s.notes[i]!, i + 1, s.notes));
  }
  return out;
}

// ---- Activity (in the Notes tab) ----

/** Sites whose Activity section is open: kept across redraws. */
const activityOpen = new Set<string>();

/**
 * What happened to a site's notes, newest first: added, copied, sent, filed, and the
 * agent's answers. Collapsed under the site's notes until opened; Clear sent notes is here.
 */
function siteActivity(origin: string, notes: Annotation[]): HTMLElement {
  const events: Array<{ n: number; status: string; text: string | Node; quote: string; at?: string }> = [];
  notes.forEach((a, i) => {
    const n = i + 1;
    const quote = a.comment.length > 80 ? `${a.comment.slice(0, 79)}…` : a.comment;
    // Oldest first within a note; the whole list is reversed below, so the newest comes first.
    events.push({ n, status: 'draft', text: 'Added', quote, at: a.createdAt });
    for (const [name, url] of Object.entries(filedLinks(a))) {
      events.push({ n, status: 'resolved', text: h('span', {}, `Filed in ${connector(name)?.title ?? name} as `, h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, linkLabel(url))), quote });
    }
    for (const name of a.sentTo ?? []) {
      if (filedLinks(a)[name]) continue;
      const c = connector(name);
      events.push({ n, status: 'pending', text: name === 'clipboard' ? 'Copied' : `Sent to ${c?.title ?? name}`, quote });
    }
    if (a.reply && a.status !== 'pending') events.push({ n, status: a.status, text: `${whoFor(origin)} ${a.status === 'resolved' ? 'fixed it' : a.status === 'dismissed' ? 'dismissed it' : 'replied'}: ${a.reply}`, quote });
  });
  events.reverse();
  const done = notes.filter((a) => !isUnsent(a)).length;
  const box: HTMLDetailsElement = h('details', { class: 'activity', 'data-origin': origin, ...(activityOpen.has(origin) ? { open: true } : {}) },
    // Noted on the click, not on 'toggle': that event comes later, and a redraw in between would close it again.
    h('summary', { onclick: () => { if (box.open) activityOpen.delete(origin); else activityOpen.add(origin); } },
      'Activity', h('span', { class: 'count' }, `${events.length} event${events.length === 1 ? '' : 's'}`)),
    h('ol', { class: 'events' }, ...events.map((e) => h('li', { class: 'event' },
      h('span', { class: `num s-${e.status}` }, e.n),
      h('span', { class: 'what' }, e.text, h('span', { class: 'quote' }, e.quote)),
      e.at ? h('time', { datetime: e.at }, new Date(e.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })) : h('span')))),
    done ? h('div', { class: 'actions' }, h('button', {
      class: 'btn sm ghost', type: 'button', onclick: () => void update(origin, (list) => list.filter((a) => isUnsent(a))),
    }, `Clear ${done} sent note${done === 1 ? '' : 's'}`)) : null);
  return box;
}

// ---- Team tab ----

/** The team's notes per site, from the last load; kept so a redraw doesn't flash empty. */
let team: Array<{ origin: string; notes: Array<{ c: Connector; t: TeamNote }>; error?: string }> | null = null;
/** The team note being picked or released, as connector|key. */
let teamBusy: string | null = null;
let teamMessage: { text: string; error: boolean } | null = null;
/** The note whose row asks the reporter why it isn't fixed, as connector|key, and what they typed. */
let teamReopen: { id: string; text: string } | null = null;
/** Deployed: the user's own notes to move to review, as connector|key. Unset ones follow the default (In Progress ones are in). */
const deployChoice = new Map<string, boolean>();
const TEAM_BUSY: Record<TeamAction, string> = {
  pick: 'Picking…', release: 'Releasing…', start: 'Starting…', review: 'Moving…', resolve: 'Resolving…', reopen: 'Sending back…',
};
let teamLoading = false;
/** The site filter the team's notes were loaded for. */
let teamFor = siteFilter;

/** The settings as last read for the Team tab: linked sites' app paths come from here. */
let teamSync: Record<string, unknown> = {};

/** A note's page on `site`, which may be another site with the app under another path. */
function onSiteOf(url: string, site: string): string {
  const from = originOf(url);
  if (!from || from === site) return url;
  return mapUrl(url, siteBase(from, teamSync), site, siteBase(site, teamSync));
}

/** Sites the user set up or has notes on, with the connectors that list the team's notes. */
async function teamSources(): Promise<Array<{ origin: string; connectors: Connector[] }>> {
  const [sync, sites] = await Promise.all([chrome.storage.sync.get(null), load()]);
  teamSync = sync;
  const origins = new Set([...sites.keys()]);
  for (const k of Object.keys(sync)) if (k.startsWith('site:')) origins.add(k.slice(5));
  // A site another one shows notes from (staging, under localhost) is listed there, not twice.
  // Each group is listed under its first site (localhost before staging, as the user ordered them).
  const linked = new Set(linkGroups(sync).flatMap((g) => g.sites.slice(1)));
  return [...origins]
    .filter((o) => (siteFilter ? o === siteFilter : !linked.has(o)))
    .map((origin) => {
      const settings = (o: string) => { const s = sync[siteKey(o)] as SiteSettings | undefined; return s ? migrateSite(s) : undefined; };
      return { origin, connectors: teamConnectors(origin, settings(origin) ?? {}, linkedOrigins(origin, sync), settings, connected) };
    })
    .filter((s) => s.connectors.length > 0);
}

async function loadTeam(): Promise<void> {
  const sources = await teamSources();
  team = await Promise.all(sources.map(async ({ origin, connectors }) => {
    const notes: Array<{ c: Connector; t: TeamNote }> = [];
    let error: string | undefined;
    for (const c of connectors) {
      try {
        const list = await send<TeamNote[]>({ type: 'connector-action', connector: c.name, action: 'team', origin });
        notes.push(...(list ?? []).map((t) => ({ c, t })));
      } catch (err) {
        error = `${c.title}: ${err instanceof Error ? err.message : String(err)}`;
      }
    }
    // Several notes can share one ticket (a batch): one row per ticket.
    const seen = new Set<string>();
    return { origin, notes: notes.filter(({ c, t }) => !seen.has(`${c.name}|${t.key}`) && !!seen.add(`${c.name}|${t.key}`)), ...(error ? { error } : {}) };
  }));
}

/** Asks the trackers again, then redraws the tab if it's still open. */
async function refreshTeam(): Promise<void> {
  if (teamLoading) return;
  teamLoading = true;
  try { await loadTeam(); } finally { teamLoading = false; }
  if (tab === 'team') await drawTeam();
}

async function drawTeam(): Promise<void> {
  const bar = filterBar(await load());
  clear(root);
  root.append(...(bar ? [bar] : []), ...teamTab());
}

/** Runs one team action in the note's tracker; never throws. */
async function teamCall(origin: string, c: Connector, t: TeamNote, action: TeamAction, reason?: string): Promise<TeamActionResult> {
  const name = c.team?.[action];
  if (!name) return { ok: false, message: `${c.title} can't do that for ${t.key} yet.` };
  try {
    // Filed from a linked site (staging, shown under localhost): the tracker uses that site's settings.
    const from = originOf(t.annotation.page.url);
    return await send<TeamActionResult>({
      type: 'connector-action', connector: c.name, action: name, origin,
      args: { key: t.key, ...(from && from !== origin ? { from } : {}), ...(reason !== undefined ? { reason } : {}) },
    });
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

let teamBusyAct: TeamAction | null = null;

async function teamAct(origin: string, c: Connector, t: TeamNote, action: TeamAction, reason?: string): Promise<void> {
  teamBusy = `${c.name}|${t.key}`;
  teamBusyAct = action;
  teamMessage = null;
  await drawTeam();
  const r = await teamCall(origin, c, t, action, reason);
  teamMessage = { text: r.message, error: !r.ok };
  if (r.ok && action === 'reopen') teamReopen = null;
  teamBusy = null;
  teamBusyAct = null;
  await refreshTeam();
}

/** The user's notes they can mark deployed: theirs, on a tracker with the flow, not in review yet. */
const deployable = (t: TeamNote) => !!t.yours?.assignee && !t.done && (t.stage === 'todo' || t.stage === 'progress');
const deployId = (c: Connector, t: TeamNote) => `${c.name}|${t.key}`;
/** Ticked to move to review: what the user chose, else In Progress ones (sent to fix) are, To Do ones aren't. */
const deployTicked = (c: Connector, t: TeamNote) => deployChoice.get(deployId(c, t)) ?? t.stage === 'progress';

/** Moves the ticked notes to review, one by one, and says how it went. */
async function markDeployed(origin: string, list: Array<{ c: Connector; t: TeamNote }>): Promise<void> {
  const chosen = list.filter(({ c, t }) => deployTicked(c, t));
  if (!chosen.length) return;
  teamBusy = 'deploy';
  teamMessage = null;
  await drawTeam();
  const failed: string[] = [];
  const moved: string[] = [];
  for (const { c, t } of chosen) {
    const r = await teamCall(origin, c, t, 'review');
    if (r.ok) { moved.push(t.key); deployChoice.delete(deployId(c, t)); } else failed.push(r.message);
  }
  teamMessage = {
    text: [moved.length ? `Moved ${moved.join(', ')} to review: the reporters can check the fixes.` : '', ...failed].filter(Boolean).join(' '),
    error: failed.length > 0,
  };
  teamBusy = null;
  await refreshTeam();
}

/** The user's notes in progress, with a tick each, and one button that moves the ticked ones to review. */
function deployBox(origin: string, list: Array<{ c: Connector; t: TeamNote }>): HTMLElement {
  const n = list.filter(({ c, t }) => deployTicked(c, t)).length;
  return h('details', { class: 'deploy', open: true, 'data-section': 'deploy' },
    h('summary', {}, `Deployed? ${list.length === 1 ? '1 of your notes' : `${list.length} of your notes`} can go to review`),
    h('p', { class: 'help' }, 'Once your fixes are on the site the reporters test, move them to review. Each reporter then checks theirs and resolves it, or sends it back.'),
    h('ul', { class: 'deploy-list' }, ...list.map(({ c, t }) => h('li', {},
      h('label', {},
        h('input', {
          type: 'checkbox', checked: deployTicked(c, t), disabled: !!teamBusy, 'data-key': t.key,
          onchange: (e: Event) => { deployChoice.set(deployId(c, t), (e.target as HTMLInputElement).checked); void drawTeam(); },
        }),
        h('b', {}, t.key), h('span', { class: 'status-name' }, t.status), h('span', { class: 'text' }, t.annotation.comment))))),
    h('div', { class: 'row' },
      h('button', { class: 'btn sm ghost', type: 'button', disabled: !!teamBusy, onclick: () => { for (const { c, t } of list) deployChoice.set(deployId(c, t), true); void drawTeam(); } }, 'All'),
      h('button', { class: 'btn sm ghost', type: 'button', disabled: !!teamBusy, onclick: () => { for (const { c, t } of list) deployChoice.set(deployId(c, t), false); void drawTeam(); } }, 'None'),
      h('span', { class: 'spacer', style: 'flex: 1' }),
      h('button', {
        class: 'btn sm primary', type: 'button', 'data-action': 'team-deploy', disabled: !!teamBusy || n === 0,
        onclick: () => void markDeployed(origin, list),
      }, teamBusy === 'deploy' ? 'Moving…' : n === 0 ? 'Move to review' : `Move ${n} to review`)));
}

/**
 * Shows the note on its page with the extension on there: the tab already on it, or the page
 * loaded in this window. Asks for access to the site first (Chrome only asks on a click), so the
 * extension can turn itself on after the page loads.
 */
function openOnPage(t: TeamNote, site: string, sendToAgent = false): void {
  // Under a site that shows another's notes (localhost showing staging's): the same page on this site.
  const url = onSiteOf(t.annotation.page.url, site);
  let origin = '';
  try { origin = new URL(url).origin; } catch { return; }
  const access = chrome.permissions.request({ origins: [hostPattern(origin)] }).catch(() => false);
  void (async () => {
    await access;
    const windowId = (await chrome.windows.getCurrent().catch(() => undefined))?.id;
    const r = await send<OpenTeamNoteReply>({ type: 'open-team-note', url, key: t.key, ...(windowId !== undefined ? { windowId } : {}), ...(sendToAgent ? { send: true } : {}) })
      .catch((err: unknown) => ({ ok: false as const, reason: 'error' as const, message: err instanceof Error ? err.message : String(err) }));
    teamMessage = r.ok ? null : { text: r.message, error: r.reason === 'error' };
    if (tab === 'team') await drawTeam();
  })();
}

function teamRow(origin: string, c: Connector, t: TeamNote): HTMLElement {
  const id = `${c.name}|${t.key}`;
  const busyHere = teamBusy === id;
  const open = !t.done && t.stage !== 'done';
  const flow = open && !!t.stage;
  const review = t.stage === 'review';
  const act = !open ? null : t.assignee === null ? 'pick' as const : t.yours?.assignee && !review ? 'release' as const : null;
  const who = review
    ? h('span', { class: 'who review' }, t.yours?.reporter ? 'Deployed: check it' : 'Deployed, in review')
    : t.assignee === null
      ? h('span', { class: 'who free' }, 'Free to pick')
      : t.yours?.assignee ? h('span', { class: 'who mine' }, 'Picked by you') : h('span', { class: 'who' }, `Picked by ${t.assignee?.name ?? 'someone'}`);
  const btn = (a: TeamAction, label: string, primary = false, title = '') => h('button', {
    class: `btn sm${primary ? ' primary' : ''}`, type: 'button', disabled: !!teamBusy, 'data-action': `team-${a}`, ...(title ? { title } : {}),
    onclick: () => { if (a === 'reopen') { teamReopen = { id, text: '' }; void drawTeam(); } else void teamAct(origin, c, t, a); },
  }, busyHere && teamBusyAct === a ? TEAM_BUSY[a] : label);
  const checks = flow && t.yours?.reporter
    ? review ? [btn('reopen', 'Not fixed', false, `Send ${t.key} back with what's still wrong`), btn('resolve', 'Fixed', true, `Close ${t.key}`)]
      : [btn('resolve', 'Resolve', false, `It's fixed already: close ${t.key}`)]
    : [];
  const deployed = flow && deployable(t) ? btn('review', 'Mark deployed', false, `The fix is deployed: move ${t.key} to review for its reporter`) : null;
  const reopen = teamReopen?.id === id ? teamReopen : null;
  const reason = reopen ? h('textarea', {
    class: 'team-reason', rows: 3, placeholder: 'What is still wrong?', 'aria-label': `Why ${t.key} isn't fixed`,
    oninput: (e: Event) => { reopen.text = (e.target as HTMLTextAreaElement).value; },
  }) as HTMLTextAreaElement : null;
  if (reason) { reason.value = reopen!.text; queueMicrotask(() => reason.focus()); }
  let page = '';
  try { const u = new URL(onSiteOf(t.annotation.page.url, origin)); page = u.pathname + u.search; } catch { /* no page */ }
  return h('li', { class: `team-note${t.yours?.assignee ? ' mine' : ''}${review ? ' review' : ''}`, 'data-key': t.key },
    h('div', { class: 'text' }, t.annotation.comment),
    h('div', { class: 'meta' },
      h('a', { class: 'key', href: t.url, target: '_blank', rel: 'noopener noreferrer', title: `Open ${t.key} in ${c.title}` }, t.key),
      h('span', {}, t.status), who,
      t.yours?.reporter ? h('span', {}, 'Filed by you') : t.reporter ? h('span', {}, `Filed by ${t.reporter.name}`) : null,
      (() => { const from = originOf(t.annotation.page.url); return from && from !== origin ? h('span', { class: 'from', title: t.annotation.page.url }, `on ${host(from)}`) : null; })()),
    h('div', { class: 'row' },
      page ? h('button', {
        class: 'btn sm ghost', type: 'button', 'data-action': 'team-open-page', title: `Show it on ${onSiteOf(t.annotation.page.url, origin)}`,
        onclick: () => openOnPage(t, origin),
      }, `Show on ${page.length > 26 ? `${page.slice(0, 25)}…` : page}`) : null,
      h('span', { class: 'spacer', style: 'flex: 1' }),
      // Picked by the user: open it on its page and send it to the site's coding agent there.
      page && t.yours?.assignee && open && !review ? h('button', {
        class: 'btn sm primary', type: 'button', 'data-action': 'team-send', title: `Show ${t.key} on its page and send it to your coding agent${t.stage === 'todo' ? '. It moves to In Progress.' : ''}`,
        onclick: () => openOnPage(t, origin, true),
      }, 'Send to agent') : null,
      deployed,
      act ? btn(act, act === 'pick' ? 'Pick' : 'Release', act === 'pick', act === 'pick' ? `Assign ${t.key} to you. Its status stays.` : '') : null,
      ...(reason ? [] : checks)),
    ...(reason ? [reason, h('div', { class: 'row' },
      h('span', { class: 'spacer', style: 'flex: 1' }),
      h('button', { class: 'btn sm ghost', type: 'button', onclick: () => { teamReopen = null; void drawTeam(); } }, 'Cancel'),
      h('button', {
        class: 'btn sm primary', type: 'button', 'data-action': 'team-reopen-send', disabled: !!teamBusy,
        onclick: () => { if (!reopen!.text.trim()) { reason.focus(); return; } void teamAct(origin, c, t, 'reopen', reopen!.text); },
      }, busyHere ? TEAM_BUSY.reopen : 'Send back'))] : []));
}

function teamTab(): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (teamMessage) out.push(h('div', { class: `result status ${teamMessage.error ? 'error' : 'ok'}`, role: 'status' }, teamMessage.text));
  if (!team) return [...out, h('div', { class: 'empty' }, 'Loading the team\'s notes…')];
  if (!team.length) {
    return [...out, h('div', { class: 'empty' },
      h('p', {}, h('strong', {}, 'No team tracker set up')),
      h('p', {}, 'Teammates\' notes come from Jira, Azure DevOps, Linear, GitHub, GitLab or ClickUp. Set one up in settings and turn it on for a site.'))];
  }
  const many = team.length > 1;
  for (const { origin, notes, error } of team) {
    const free = notes.filter(({ t }) => t.assignee === null).length;
    out.push(h('div', { class: 'label' },
      many ? h('span', { class: 'host', title: origin }, host(origin)) : null,
      h('span', {}, notes.length ? `${notes.length} open · ${free} free to pick` : 'No open notes from the team')));
    if (error) out.push(h('div', { class: 'result status error', role: 'status' }, error));
    const ready = notes.filter(({ c, t }) => deployable(t) && !!c.team?.review);
    if (ready.length) out.push(deployBox(origin, ready));
    // First what waits for the user: fixes to check, then their own work, then the rest.
    const check = notes.filter(({ t }) => t.stage === 'review' && t.yours?.reporter);
    const mine = notes.filter(({ t }) => t.yours?.assignee && !check.some((x) => x.t === t));
    const rest = notes.filter(({ t }) => !check.some((x) => x.t === t) && !mine.some((x) => x.t === t));
    if (check.length) out.push(h('div', { class: 'label' }, h('span', {}, `Waiting for you to check · ${check.length}`)));
    if (check.length) out.push(h('ol', { class: 'list' }, ...check.map(({ c, t }) => teamRow(origin, c, t))));
    if (check.length && (mine.length || rest.length)) out.push(h('div', { class: 'label' }, h('span', {}, 'Everything else')));
    if (mine.length || rest.length) out.push(h('ol', { class: 'list' }, ...[...mine, ...rest].map(({ c, t }) => teamRow(origin, c, t))));
  }
  out.push(h('div', { class: 'actions' },
    h('button', { class: 'btn sm ghost', type: 'button', disabled: teamLoading, onclick: () => { teamMessage = null; team = null; void drawTeam().then(refreshTeam); } }, 'Refresh'),
    h('span', { class: 'help', style: 'color: var(--muted); font-size: 12px' }, 'Once someone picks a note, only they and its reporter see it.')));
  return out;
}

// ---- Page ----

const tabs = (['notes', 'team', 'replay', 'claude'] as const).map((t) => h('button', {
  class: 'tab', type: 'button', role: 'tab', id: `tab-${t}`, 'aria-controls': 'panel',
  onclick: () => { tab = t; try { localStorage.setItem(TAB_KEY, t); } catch { /* fine */ } void render(true); },
}, TAB_LABELS[t]));
const gear = h('button', { class: 'gear', type: 'button', 'data-action': 'settings', title: 'Settings', 'aria-label': 'Settings', onclick: () => void send({ type: 'open-options' }) });
gear.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 7h-9M14 17H4"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/></svg>';
/** Switches tab for the tour as a click would, once the tab has drawn. */
async function showTab(t: Tab): Promise<void> {
  if (tab === t && root.getAttribute('aria-labelledby') === `tab-${t}`) return;
  tab = t;
  try { localStorage.setItem(TAB_KEY, t); } catch { /* fine */ }
  await render(true);
}
function tourPanel(): void {
  const from = tab;
  runPageTour('panel', panelTourSteps(agentTabLabel(), showTab), {
    label: 'Side panel tour',
    next: { label: 'Next: settings', run: () => void send({ type: 'open-options', section: 'sites', tour: true }).catch(() => {}) },
    // Back on the tab the user was on.
    onEnd: () => void showTab(from),
  });
}
tourButton(tourPanel);
const root = h('main', { id: 'panel', role: 'tabpanel' });
document.body.append(
  h('header', { class: 'top' }, h('span', { class: 'brand', title: 'Agentic UI' }, h('i', { class: 'logo' }), h('span', { class: 'brand-name' }, 'Agentic UI')), h('nav', { class: 'tabs', role: 'tablist', 'aria-label': 'Views' }, ...tabs), gear),
  root,
);

const claude = claudeTab();
const replay = replayTab();

/** Redraws the open tab. */
/** Which site's notes to show, when there's more than one site (or a site is chosen). */
/** The site filter, when there's more than one site; on the Notes tab, with Export for the site chosen. */
function filterBar(sites: Sites, withExport = false): HTMLElement | null {
  if (sites.size < 2 && !siteFilter) return null;
  const total = [...sites.values()].reduce((n, s) => n + s.notes.length, 0);
  const select = h('select', {
    id: 'site-filter',
    onchange: () => { setSiteFilter(select.value); selected = null; void render(true); },
  },
  h('option', { value: '' }, `All sites (${total})`),
  ...[...sites].map(([origin, s]) => h('option', { value: origin, selected: origin === siteFilter }, `${host(origin)} (${s.notes.length})`)));
  // Export works on one site: with All sites, the button waits for a choice.
  const exportButton = withExport ? h('button', {
    class: 'btn sm', type: 'button', 'data-action': 'export-site', disabled: !siteFilter,
    title: siteFilter ? `Save ${host(siteFilter)}'s notes as a PDF, spreadsheet, web page, Markdown or JSON file` : 'Choose a site to export its notes',
    onclick: () => { if (siteFilter) void send({ type: 'open-export', origin: siteFilter }).catch(() => {}); },
  }, 'Export') : null;
  return h('div', { class: 'filter' }, h('label', { for: 'site-filter' }, 'Site'), select, exportButton);
}

async function render(switching = false): Promise<void> {
  // Don't re-render under the user's cursor while they edit a comment.
  // Don't redraw under a field being typed in; it happens when the field loses focus.
  const typing = document.activeElement instanceof HTMLTextAreaElement || (document.activeElement instanceof HTMLInputElement && document.activeElement.type === 'text');
  if (!switching && typing) { deferred = true; return; }
  deferred = false;
  for (const b of tabs) b.setAttribute('aria-selected', String(b.id === `tab-${tab}`));
  await loadAgents([siteFilter]);
  tabs.find((b) => b.id === 'tab-claude')!.textContent = agentTabLabel();
  root.setAttribute('aria-labelledby', `tab-${tab}`);
  // The agent tab updates itself from the bridge; note changes don't redraw it.
  if (tab === 'claude') {
    if (!switching) return;
    clear(root);
    await claude.show(root, siteFilter);
    return;
  }
  claude.hide();
  // The Replay tab reads the active tab's kept minutes; it refreshes itself, not on note changes.
  if (tab === 'replay') {
    if (!switching) return;
    clear(root);
    await replay.show(root);
    return;
  }
  replay.hide();
  if (tab === 'team') {
    // Asks the trackers when the tab (or another site) is chosen; other redraws use the last answer.
    if (switching && !teamBusy) { if (siteFilter !== teamFor) team = null; teamFor = siteFilter; void refreshTeam(); }
    await drawTeam();
    return;
  }
  const sites = await load();
  await loadAgents(sites.keys());
  tabs.find((b) => b.id === 'tab-claude')!.textContent = agentTabLabel();
  // A chosen site whose notes were all cleared: back to every site.
  if (siteFilter && !sites.has(siteFilter)) setSiteFilter('');
  const shown: Sites = siteFilter ? new Map([[siteFilter, sites.get(siteFilter)!]]) : sites;
  const bar = filterBar(sites, true);
  const y = scrollY;
  clear(root);
  if (sites.size === 0) {
    // E.g. "Deleted SHOP-142 in Jira." after deleting the last note.
    const last = [...messages.values()].at(-1);
    if (last) root.append(h('div', { class: `result status ${last.error ? 'error' : 'ok'}`, role: 'status' }, last.text));
    root.append(h('div', { class: 'empty' },
      h('p', {}, h('strong', {}, 'No notes yet')),
      h('p', {}, 'Click the extension icon on a page, then click any element to leave a note. Notes from every page show up here.')));
    return;
  }
  // Export: beside the site filter for the site chosen, and under each site's notes (the export connector).
  if (bar) root.append(bar);
  root.append(...notesTab(shown));
  if (!switching) scrollTo(0, y);
}

/**
 * Opened from a page's Notes button: show the requested tab, with that site's first draft
 * (or first note) selected. Requests older than a few seconds are stale and ignored.
 */
async function follow(req: { tab?: string; origin?: string; at?: number; tour?: boolean } | undefined): Promise<void> {
  if (!req?.tab || !req.at || Date.now() - req.at > 10_000) return;
  tab = isTab(req.tab) ? req.tab : 'notes';
  // Activity is part of Notes now: open it for the site asked about.
  if (req.tab === 'activity' && req.origin) activityOpen.add(req.origin);
  try { localStorage.setItem(TAB_KEY, tab); } catch { /* fine */ }
  if (req.origin) {
    // Opened from a site: show just that site's notes.
    setSiteFilter(req.origin);
    const notes = (await load()).get(req.origin)?.notes ?? [];
    const first = notes.find((a) => isUnsent(a)) ?? notes[0];
    if (first) selected = { origin: req.origin, id: first.id };
  }
  await render(true);
  if (req.origin) document.querySelector('.note[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
  // Sent on from the toolbar's tour.
  if (req.tour) tourPanel();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes[PANEL_REQUEST_KEY]) void follow(changes[PANEL_REQUEST_KEY].newValue as never);
  if (area === 'local' && Object.keys(changes).some((k) => ANNOTATIONS_KEY.test(k))) void render();
  // The site's agent changed (another one connected): rename the tab and labels, without redrawing the agent tab under the user.
  if (area === 'local') {
    const renamed = Object.entries(changes).filter(([k]) => k.startsWith('agent:'));
    for (const [k, c] of renamed) { if (c.newValue) agents.set(k.slice('agent:'.length), String(c.newValue)); else agents.delete(k.slice('agent:'.length)); }
    if (renamed.length) { tabs.find((b) => b.id === 'tab-claude')!.textContent = agentTabLabel(); if (tab !== 'claude') void render(); }
  }
});
document.addEventListener('focusout', () => setTimeout(() => { if (deferred) void render(); }, 0));
void render(true)
  .then(async () => follow((await chrome.storage.session.get(PANEL_REQUEST_KEY))[PANEL_REQUEST_KEY] as never))
  .then(() => offerPageTour('panel', tourPanel));

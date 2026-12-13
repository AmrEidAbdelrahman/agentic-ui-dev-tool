// The options page. Connector settings are generated from each connector's config
// schema, so a new connector gets a form without code here. Secrets
// (fields marked writeOnly) stay in chrome.storage.local and are never exported.

import { DEFAULT_RULES, splitSecrets, validateConfig, type ConfigOption, type ReportSection, type SeverityRule } from '@agentic-ui/core';
import { chromeAiStatus, downloadChromeAi } from './improve/chrome-ai.js';
import { DEFAULT_OLLAMA, IMPROVE_KEY, IMPROVE_SECRET_KEY, normalizeImprove, PROVIDERS, providerHosts, type KeyProvider } from './improve/settings.js';
import { CONNECTORS, connectedDestinations, connector, DESTINATIONS, siteAgent, siteConnectors, siteDestination, type Connector } from './connectors/index.js';
import { worker } from './connectors/worker.js';
import {
  DEFAULT_DETAILS, DETAIL_GROUPS, DETAILS_KEY, detailSettings, handlerKey, hostPattern, siteSecretKey, linkedOrigins, linkGroups, LINKS_KEY, type LinkGroup, mergeGroups, migrateSite, normBase, originOf, storedGroups, PAIR_COMMAND, PLUGIN_REPO, requestOrigins, secretKey, send, SETUP_AGENTS, SETUP_COMMAND, siteKey, TOOLBAR_SETTINGS_KEY,
  type BuildSource, type DetailKey, type Env, type SiteSettings,
} from './shared.js';
import { clear, h, injectCss, status } from './ui.js';
import { offerPageTour, resetTours, runPageTour, settingsTourSteps, tourButton } from './tours.js';

declare const __FIREFOX__: boolean;
/** The browser asking for access, in messages. */
const BROWSER = __FIREFOX__ ? 'Firefox' : 'Chrome';
/** Where the notes list and the Replay and Team tabs live. */
const PANEL = __FIREFOX__ ? 'notes sidebar' : 'side panel';

injectCss();
document.head.append(h('style', {}, /* css */ `
.layout { display: grid; grid-template-columns: 216px minmax(0, 1fr); min-height: 100vh; }
.page { width: 100%; max-width: 760px; margin: 0 auto; padding: 28px 24px 60px; display: grid; gap: 14px; align-content: start; }

/* Sidebar */
.side { position: sticky; top: 0; height: 100vh; overflow-y: auto; display: flex; flex-direction: column; gap: 16px;
  padding: 22px 12px; background: var(--surface); border-right: 1px solid var(--line); }
.side .brand { display: grid; gap: 4px; padding: 0 8px; }
.side .brand strong { font-weight: 600; }
.side .brand .small { white-space: normal; }
.side .group { display: grid; gap: 2px; }
.side .group-label { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--faint); padding: 0 8px 4px; }
.side a { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 7px; color: var(--muted); text-decoration: none; white-space: nowrap; }
.side a:hover { background: var(--raised); color: var(--fg); }
.side a[aria-current="page"] { background: var(--accent-soft); color: var(--fg); font-weight: 500; }
.side a:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.side a .dot { margin-left: auto; }
.side .foot { margin-top: auto; display: grid; gap: 6px; padding: 0 8px; }

/* Get started */
.welcome-hero { display: grid; gap: 6px; }
.welcome-hero p { margin: 0; color: var(--muted); font-size: 14px; }
.feature-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 320px), 1fr)); gap: 12px; }
.feature { display: grid; gap: 8px; align-content: start; }
.feature h2 { display: flex; align-items: center; gap: 8px; margin: 0; font-size: 14px; }
.feature h2 .n { display: inline-grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; background: var(--accent-soft); color: var(--accent); font-size: 12px; flex: none; }
.feature p { margin: 0; color: var(--muted); }
.feature ul { margin: 0; padding-left: 18px; display: grid; gap: 3px; color: var(--muted); }
.feature .row { margin-top: 2px; }
.feature a.btn { text-decoration: none; }
kbd { font-family: var(--mono); font-size: 11.5px; padding: 1px 5px; border-radius: 5px; border: 1px solid var(--line-strong); background: var(--raised); }

/* One section (tab) at a time */
.sec-head { margin: 0 0 2px; font-size: 20px; font-weight: 600; }
.sec-head:focus { outline: none; }
.sec-content { padding-top: 4px; }

/* Sites: the list */
.sec-top { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.sec-top .sec-head { flex: 1; }
.site-list { display: grid; grid-template-columns: fit-content(42%) minmax(0, 1fr) auto; padding: 0; overflow: hidden; }
.site-row { grid-column: 1 / -1; display: grid; grid-template-columns: subgrid; gap: 8px 16px; align-items: center; padding: 12px 16px; }
.site-row + .site-row { border-top: 1px solid var(--line); }
.site-row.head { padding: 8px 16px; background: var(--raised); font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--faint); }
.site-row:not(.head):hover { background: color-mix(in srgb, var(--raised) 55%, transparent); }
.site-main { display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; }
.site-name { min-width: 0; max-width: 100%; padding: 0; border: 0; background: none; color: inherit; font: 600 13px/1.4 var(--mono); text-align: left; overflow-wrap: anywhere; cursor: pointer; }
.site-name:hover { color: var(--accent); }
.site-name:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
.site-meta { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; }
.chip, .flag { display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 8px; border-radius: 999px; font-size: 12px; white-space: nowrap; }
.chip { background: var(--accent-soft); color: var(--fg); }
.chip .chip-note { color: var(--muted); }
.chip.warn { background: color-mix(in srgb, var(--pending) 18%, transparent); }
.flag { border: 1px dashed var(--line-strong); color: var(--muted); }
.site-actions { display: flex; gap: 4px; justify-content: flex-end; }
.empty { grid-column: 1 / -1; display: grid; justify-items: center; gap: 6px; padding: 36px 16px; text-align: center; }
.empty p { margin: 0 0 8px; max-width: 360px; }
@media (max-width: 640px) {
  .site-list { grid-template-columns: minmax(0, 1fr) auto; }
  .site-row .site-meta { grid-column: 1 / -1; grid-row: 2; }
  .site-row.head { display: none; }
}

/* Dialogs */
.dlg { width: min(640px, calc(100vw - 32px)); max-height: min(86vh, 900px); padding: 0; border: 1px solid var(--line); border-radius: 14px;
  background: var(--bg); color: var(--fg); box-shadow: 0 24px 64px rgba(0, 0, 0, 0.28); }
.dlg[open] { display: grid; grid-template-rows: auto minmax(0, 1fr) auto; }
.dlg.sm { width: min(440px, calc(100vw - 32px)); }
.dlg::backdrop { background: rgba(10, 10, 14, 0.45); }
.dlg-head { display: flex; align-items: flex-start; gap: 12px; padding: 16px 20px; border-bottom: 1px solid var(--line); background: var(--surface); }
.dlg-head > div { flex: 1; min-width: 0; }
.dlg-head h2 { margin: 0; font-size: 16px; }
.dlg-head p { margin: 2px 0 0; overflow-wrap: anywhere; }
.dlg.sm .dlg-head { border-bottom: 0; }
.dlg-body { overflow-y: auto; padding: 16px 20px; }
.dlg.sm .dlg-body { padding-top: 0; background: var(--surface); }
.dlg.sm .dlg-body p { margin: 0; }
.dlg-foot { display: flex; align-items: center; gap: 8px; padding: 12px 20px; border-top: 1px solid var(--line); background: var(--surface); }
.dlg-foot .grow, .grow { flex: 1; min-width: 0; }
.dlg.sm .dlg-foot { border-top: 0; }
.btn.icon { width: 28px; padding: 0; justify-content: center; }
.btn.danger-fill { background: var(--danger); border-color: transparent; color: #fff; }
.btn.danger-fill:hover:not(:disabled) { background: color-mix(in srgb, var(--danger) 85%, #000); }
.mono { font-family: var(--mono); }
@media (prefers-reduced-motion: no-preference) {
  .dlg[open] { animation: dlg-in 0.18s cubic-bezier(0.2, 0.8, 0.2, 1); }
  .dlg[open]::backdrop { animation: fade-in 0.18s ease-out; }
}
@keyframes dlg-in { from { opacity: 0; transform: translateY(8px) scale(0.98); } }
@keyframes fade-in { from { opacity: 0; } }

/* Sites: the form, in groups */
.site-form { display: grid; gap: 14px; }
.crumbs ol { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 10px; padding: 0; list-style: none; font-size: 13px; color: var(--muted); }
.crumbs li { display: flex; gap: 6px; align-items: center; min-width: 0; overflow-wrap: anywhere; }
.crumbs li + li::before { content: "›"; color: var(--faint); }
.crumbs a { color: var(--muted); text-decoration: none; }
.crumbs a:hover { color: var(--accent); text-decoration: underline; }
.crumbs [aria-current] { color: var(--fg); }
.site-page { display: grid; gap: 16px; }
.conn-modes { display: grid; gap: 10px; }
.mode-body { display: grid; gap: 10px; margin-left: 28px; padding-left: 12px; border-left: 2px solid var(--line); }
.site-page-head { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.site-page-head .sec-head { min-width: 0; overflow-wrap: anywhere; }
.site-tabs { display: flex; gap: 2px; overflow-x: auto; border-bottom: 1px solid var(--line); scrollbar-width: none; }
.site-tabs .tab { flex: none; padding: 8px 12px; border: 0; border-bottom: 2px solid transparent; margin-bottom: -1px; background: none; color: var(--muted); font: inherit; font-weight: 500; cursor: pointer; border-radius: 6px 6px 0 0; }
.site-tabs .tab:hover { color: var(--fg); background: var(--raised); }
.site-tabs .tab[aria-selected="true"] { color: var(--accent); border-bottom-color: var(--accent); }
.site-tabs .tab:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.site-page .form-group > header p { margin: 0; }
.site-page-foot { position: sticky; bottom: 0; display: flex; align-items: center; gap: 8px; padding: 12px 0; border-top: 1px solid var(--line); background: var(--bg); }
.form-group { display: grid; gap: 12px; padding: 14px 16px; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); }
.form-group > header h3 { margin: 0; font-size: 13.5px; }
.form-group > header .help { margin: 2px 0 0; color: var(--muted); font-size: 12px; }
.build-row { display: grid; grid-template-columns: 180px minmax(0, 1fr); gap: 8px; }
.url-list { display: grid; gap: 6px; }
.url-row { display: flex; gap: 6px; align-items: center; }
.url-row input { flex: 1; min-width: 0; }
.url-add { justify-self: start; }
.link-groups { display: grid; gap: 16px; }
.link-group { display: grid; gap: 14px; }
.link-group-head { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.link-group-head input { flex: 1 1 220px; min-width: 0; font-weight: 600; }
.link-sites { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 11rem) auto; gap: 6px 8px; align-items: center; }
.link-sites .cols { display: contents; font-size: 12px; color: var(--muted); }
.link-group-foot { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.link-group-foot .grow { flex: 1; }
@media (max-width: 560px) { .link-sites { grid-template-columns: minmax(0, 1fr) 6.5rem auto; } }
@media (max-width: 560px) { .build-row { grid-template-columns: 1fr; } }
.conns { display: grid; gap: 6px; }
.conn { border: 1px solid var(--line); border-radius: 10px; padding: 6px 10px; }
.conn-head { display: flex; align-items: center; gap: 8px; min-height: 28px; }
.conn-body { display: grid; gap: 10px; padding: 8px 0 6px; border-top: 1px solid var(--line); margin-top: 6px; }
/* Switches sit at the right end of their row. */
.check { justify-content: space-between; gap: 16px; }
.check > span { flex: 1; min-width: 0; }
.check > input { order: 2; }
.conn-head .check { flex: 1; align-items: center; }
.conn-head .check > input { margin-top: 0; }
.check .help { color: var(--muted); font-size: 12px; }

@media (max-width: 720px) {
  .layout { grid-template-columns: 1fr; grid-template-rows: auto 1fr; }
  .side { height: auto; z-index: 2; flex-direction: row; align-items: center; gap: 4px; overflow-x: auto; padding: 8px 16px;
    border-right: 0; border-bottom: 1px solid var(--line); }
  .side .brand, .side .group-label, .side .foot { display: none; }
  .side .group { flex: none; }
  .side .group { display: flex; gap: 4px; }
  .page { padding: 20px 16px 60px; }
}
.grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
@media (max-width: 560px) { .grid2 { grid-template-columns: 1fr; } }
.map { display: grid; gap: 8px; padding: 10px; border: 1px dashed var(--line-strong); border-radius: 10px; }
fieldset { border: 0; padding: 0; margin: 0; display: grid; gap: 6px; }
legend { font-weight: 500; margin-bottom: 4px; padding: 0; }
.connection { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--raised); }
.conn-state { display: flex; align-items: center; gap: 8px; min-width: 0; overflow-wrap: anywhere; }
.dot { width: 9px; height: 9px; border-radius: 50%; background: var(--faint); flex: none; }
.dot.ok { background: var(--ok); }
.dot.error { background: var(--danger); }
.dot.busy { background: var(--pending); }
[hidden] { display: none !important; }

/* Destination pages */
.sub-head { margin: 10px 0 0; font-size: 15px; font-weight: 600; }
.steps { margin: 0; padding-left: 20px; display: grid; gap: 8px; }
.steps code { overflow-wrap: anywhere; }
.steps code.block { display: block; width: fit-content; max-width: 100%; margin-top: 6px; padding: 6px 10px; }
.cmd { display: flex; align-items: center; gap: 6px; margin-top: 6px; min-width: 0; }
.cmd code.block { margin-top: 0; min-width: 0; }
.agent-setup { padding: 8px 12px; }
.agent-setup summary { cursor: pointer; padding: 2px 0; }
.agent-setup[open] summary { margin-bottom: 8px; }
.sec-content a { color: var(--accent); }
.dest-site { display: grid; gap: 12px; padding: 12px 16px; }
.dest-site-head { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.dest-site-head .title { flex: 1; min-width: 0; font-family: var(--mono); font-weight: 600; overflow-wrap: anywhere; }
.dest-site-head .check { flex: none; align-items: center; gap: 10px; color: var(--muted); font-size: 12.5px; }
.dest-site-head .check > input { margin-top: 0; }

/* Every checkbox on this page is an on/off switch, like the toolbar's. */
input[type="checkbox"] {
  appearance: none; -webkit-appearance: none; flex: none; position: relative; width: 32px; height: 18px; margin: 1px 0 0;
  border-radius: 9px; background: var(--line-strong); cursor: pointer; transition: background-color 0.2s;
}
input[type="checkbox"]::after {
  content: ""; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25); transition: translate 0.2s cubic-bezier(0.2, 0.8, 0.2, 1);
}
input[type="checkbox"]:checked { background: var(--accent); }
input[type="checkbox"]:checked::after { translate: 14px 0; }
/* A group with some details on: knob in the middle. */
input[type="checkbox"]:indeterminate { background: color-mix(in srgb, var(--accent) 45%, var(--line-strong)); }
input[type="checkbox"]:indeterminate::after { translate: 7px 0; }
input[type="checkbox"]:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
input[type="checkbox"]:disabled { opacity: 0.5; cursor: default; }
@media (prefers-reduced-motion: reduce) { input[type="checkbox"], input[type="checkbox"]::after { transition: none; } }
/* Details in tickets and reports */
.sev-rows { display: grid; gap: 8px; }
.sev-maps { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 8px; }
.sev-maps input { width: 100%; }
.details { display: grid; gap: 0; padding: 0; overflow: hidden; }
.detail-bar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; padding: 10px 16px; border-bottom: 1px solid var(--line); background: var(--raised); }
.detail-total { font-weight: 500; }
.detail-bar .status { flex: 1; min-width: 0; }
.detail-bar .btn { margin-left: auto; }
.detail-group { display: grid; gap: 4px; padding: 14px 16px; }
.detail-group + .detail-group { border-top: 1px solid var(--line); }
.detail-group > header { display: flex; align-items: flex-start; gap: 12px; }
.group-switch { display: contents; cursor: pointer; }
.group-switch > span { flex: 1; min-width: 0; display: grid; gap: 2px; cursor: pointer; }
.group-switch > input { order: 2; }
.detail-group h3 { margin: 0; font-size: 13.5px; }
.detail-group .count { font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; white-space: nowrap; padding-top: 2px; }
.details .help { color: var(--muted); font-size: 12px; }
.details .help a { color: var(--accent); }
.detail-list { display: grid; gap: 2px; margin: 6px 0 0; }
.detail { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 3px 16px; align-items: start; padding: 7px 8px; margin: 0 -8px; border-radius: 8px; cursor: pointer; }
.detail:hover { background: var(--raised); }
.detail:has(input:focus-visible) { outline: 2px solid var(--accent); outline-offset: -2px; }
.detail > input { grid-column: 2; grid-row: 1; }
.detail .name { grid-column: 1; grid-row: 1; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-weight: 500; }
.detail .ex { grid-column: 1; justify-self: start; max-width: 100%; padding: 1px 6px; border-radius: 5px; background: var(--raised);
  font: 11.5px/1.6 var(--mono); color: var(--muted); overflow-wrap: anywhere; }
.detail:hover .ex { background: var(--surface); }
.detail .help { grid-column: 1; }
.detail:has(input:not(:checked)) .name, .detail:has(input:not(:checked)) .ex { opacity: 0.6; }
`));

/** Connectors with a page under Destinations: a settings form, a setup guide or per-site blocks. */
const SETUP_PAGES = CONNECTORS.filter((c) => c.settings || c.guide || c.siteBlock);
const page = h('main', { class: 'page' });

/** "a, b or c". */
const listOf = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`);

/** For unique element ids. */
let uid = 0;

// ---- Sections: one shown at a time, picked in the sidebar ----

function section(id: string, title: string, ...children: (Node | null)[]): HTMLElement {
  return h('section', { id, class: 'sec', hidden: true, 'aria-labelledby': `${id}-title` },
    h('div', { class: 'sec-top' }, h('h1', { class: 'sec-head', id: `${id}-title`, tabindex: -1 }, title)),
    h('div', { class: 'sec-content stack' }, ...children));
}

const allSections = () => [...page.querySelectorAll<HTMLElement>('section.sec')];
const navLinks = new Map<string, HTMLAnchorElement>();
const navDots = new Map<string, HTMLElement>();

/**
 * Shows one section and hides the rest. Unknown ids show the first. `sites/<origin>/<tab>` is a
 * site's page in Sites, and `sites/new` the page to add one.
 */
function reveal(id: string): void {
  const secs = allSections();
  const [base, sub, tab] = id.split('/');
  const target = secs.find((s) => s.id === base) ?? secs[0];
  if (!target) return;
  for (const s of secs) s.hidden = s !== target;
  for (const [k, a] of navLinks) a.setAttribute('aria-current', k === target.id ? 'page' : 'false');
  navLinks.get(target.id)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (target.id === 'sites' && sub) {
    const origin = sub === 'new' ? undefined : originOf(decodeURIComponent(sub)) ?? undefined;
    if (sub === 'new' || origin) { void openSiteForm(origin, tab); return; }
  }
  if (target.id === 'sites') showSitesList();
  if (location.hash.slice(1) !== target.id) history.replaceState(null, '', `${location.search}#${target.id}`);
  document.title = `${target.querySelector('.sec-head')?.textContent ?? 'Settings'} · Agentic UI settings`;
  window.scrollTo({ top: 0 });
}

/** Shows a destination's connection state next to its sidebar link. */
function markNav(id: string, state: 'idle' | 'busy' | 'ok' | 'error'): void {
  const d = navDots.get(id);
  if (!d) return;
  d.className = `dot ${state}`;
  d.hidden = state === 'idle';
  d.title = { idle: '', busy: 'Connecting', ok: 'Connected', error: 'Not connected' }[state];
}

function sidebar(): HTMLElement {
  const link = (id: string, label: string, dot = false) => {
    const a = h('a', { href: `#${id}`, 'aria-current': 'false' }, h('span', {}, label));
    if (dot) {
      const d = h('i', { class: 'dot', hidden: true });
      navDots.set(id, d);
      a.append(d);
    }
    a.addEventListener('click', (e) => {
      e.preventDefault();
      reveal(id);
      page.querySelector<HTMLElement>(`#${id} .sec-head`)?.focus({ preventScroll: true });
    });
    navLinks.set(id, a);
    return a;
  };
  const group = (label: string, ...links: HTMLElement[]) =>
    h('div', { class: 'group' }, h('div', { class: 'group-label' }, label), ...links);
  return h('nav', { class: 'side', 'aria-label': 'Settings sections' },
    h('div', { class: 'brand' }, h('strong', {}, 'Agentic UI settings'),
      h('span', { class: 'small muted' }, `Notes go only where you send them: ${listOf(CONNECTORS.map((c) => c.title))}.`)),
    group('Start', link('welcome', 'Get started')),
    group('Pages', link('sites', 'Sites'), link('links', 'Linked sites')),
    SETUP_PAGES.length ? group('Destinations', ...SETUP_PAGES.map((c) => link(`handler-${c.name}`, c.title, !!c.settings))) : null,
    group('Notes', link('details', 'Details in tickets'), link('improve', 'Ticket fields'), link('connect-ai', 'Connect AI')),
    group('More', link('presets', 'Team presets'), link('general', __FIREFOX__ ? 'Shortcuts' : 'Shortcut')),
    h('div', { class: 'foot' },
      h('span', { class: 'small muted' }, `Version ${chrome.runtime.getManifest().version}`)));
}

document.body.append(h('div', { class: 'layout' }, sidebar(), page));

// ---- Helpers ----

const sync = <T>(key: string) => chrome.storage.sync.get(key).then((r) => r[key] as T | undefined);
const local = <T>(key: string) => chrome.storage.local.get(key).then((r) => r[key] as T | undefined);


// ---- Handler settings (generated from the schema) ----

/** A destination's connection form: on its own page (the default), or on a site's page (`embedded`). */
interface ConnectorForm {
  form: HTMLFormElement;
  /** Checks the fields, marks the wrong ones, and splits the values into what syncs and the secrets. */
  check(): { ok: true; plain: Record<string, unknown>; secrets: Record<string, unknown> } | { ok: false };
  /** Asks Chrome for the hosts the form's details need; call inside the click. */
  askAccess(): Promise<boolean>;
  /** The host patterns the form's details need. */
  hosts(): string[];
}

async function connectorForm(c: Connector, o: { values: Record<string, unknown>; prefix: string; embedded?: boolean; onSave?: (plain: Record<string, unknown>, secrets: Record<string, unknown>) => Promise<void> }): Promise<ConnectorForm> {
  // The settings page may load the sending code: it needs configOptions and checkConfig.
  const handler = await worker(c.name)!.create();
  const schema = c.settings!.schema;
  const values: Record<string, unknown> = { ...o.values };
  const errors = new Map<string, HTMLElement>();
  const wrappers = new Map<string, HTMLElement>();
  const loadButtons = new Map<string, HTMLButtonElement>();
  const result = h('div', { class: 'status', role: 'status' });
  const name = c.title;
  const optionFields = Object.keys(schema.properties).filter((k) => schema.properties[k]!['x-options']);
  /** Options fields this one waits for. */
  const optionDeps = (k: string) => (schema.properties[k]!['x-depends'] ?? []).filter((d) => optionFields.includes(d));
  /** Plain fields the options load with (site, token…): changing one means connecting again. */
  const connectionFields = new Set(optionFields.flatMap((k) => schema.properties[k]!['x-depends'] ?? []).filter((d) => !optionFields.includes(d)));
  const form = h('form', { class: 'stack', novalidate: true });

  const current = (): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(schema.properties)) {
      const el = form.elements.namedItem(key) as HTMLInputElement | HTMLSelectElement | null;
      if (field['x-map']) {
        const map: Record<string, string> = {};
        form.querySelectorAll<HTMLInputElement>(`[data-map="${key}"]`).forEach((i) => { if (i.value.trim()) map[i.dataset.key!] = i.value.trim(); });
        if (Object.keys(map).length) out[key] = JSON.stringify(map);
      } else if (el) {
        out[key] = el instanceof HTMLInputElement && el.type === 'checkbox' ? el.checked : el.value;
      }
    }
    return out;
  };
  /** What the form shows, over what is saved (map fields not loaded yet keep their saved value). */
  const merged = () => ({ ...values, ...current() });

  const hostsFor = (v: Record<string, unknown>): string[] => c.settings!.hosts(v);

  /**
   * Asks Chrome for access to the handler's hosts. Must start inside the click,
   * before any other await, or Chrome refuses to show the prompt.
   */
  const askAccess = (): Promise<boolean> => {
    const hosts = hostsFor(current());
    return hosts.length ? requestOrigins(hosts) : Promise.resolve(true);
  };

  // ---- Connection status ----

  const dot = h('i', { class: 'dot' });
  const statusText = h('span', {}, 'Not connected');
  const connectBtn = h('button', { type: 'button', class: 'btn primary', 'data-action': 'connect' }, 'Connect');
  const connection = h('div', { class: 'connection', role: 'status', 'aria-live': 'polite' },
    h('div', { class: 'conn-state' }, dot, statusText), h('span', { class: 'spacer' }), connectBtn);
  const setConnection = (state: 'idle' | 'busy' | 'ok' | 'error', text: string) => {
    dot.className = `dot ${state}`;
    if (!o.embedded) markNav(`handler-${c.name}`, state);
    statusText.textContent = text;
    connectBtn.disabled = state === 'busy';
    connectBtn.textContent = state === 'ok' ? 'Reconnect' : 'Connect';
  };

  async function loadOptions(key: string): Promise<boolean> {
    const field = schema.properties[key]!;
    const v = merged();
    const missing = (field['x-depends'] ?? []).filter((d) => !v[d]);
    const err = errors.get(key)!;
    if (missing.length) { err.textContent = `Choose ${missing.map((m) => schema.properties[m]?.title ?? m).join(', ')} first.`; return false; }
    const button = loadButtons.get(key);
    if (button) { button.disabled = true; button.textContent = 'Loading…'; }
    try {
      const opts = await handler.configOptions!(key, v);
      err.textContent = '';
      if (field['x-map']) renderMap(key, opts);
      else renderSelect(key, opts);
      return true;
    } catch (e) {
      err.textContent = friendly(e);
      return false;
    } finally {
      if (button) { button.disabled = false; button.textContent = 'Reload'; button.setAttribute('aria-label', `Reload ${field.title} choices`); }
    }
  }

  /** Browsers report a blocked or failed request as "Failed to fetch"; say what to do instead. */
  const friendly = (e: unknown): string => {
    const m = e instanceof Error ? e.message : String(e);
    return /failed to fetch|networkerror/i.test(m)
      ? `Couldn't reach ${name}. Check the site address, then click Connect and allow access when ${BROWSER} asks.`
      : m;
  };

  function renderSelect(key: string, opts: ConfigOption[]): void {
    const field = schema.properties[key]!;
    const el = form.elements.namedItem(key) as HTMLSelectElement | HTMLInputElement;
    const value = el.value || String(values[key] ?? '');
    const select = h('select', { name: key, id: `f-${o.prefix}-${key}` },
      h('option', { value: '' }, opts.length ? field['x-empty'] ?? 'Choose…' : 'Nothing found'),
      ...opts.map((o) => h('option', { value: o.value, selected: o.value === value }, o.label)));
    el.replaceWith(select);
  }

  function renderMap(key: string, opts: ConfigOption[]): void {
    const box = wrappers.get(key)!.querySelector('.map')!;
    let saved: Record<string, string> = {};
    try { saved = JSON.parse(String(values[key] ?? '{}')) as Record<string, string>; } catch { /* empty */ }
    clear(box);
    if (opts.length === 0) { box.append(h('span', { class: 'help' }, 'This issue type needs nothing more.')); return; }
    for (const o of opts) {
      box.append(h('label', { class: 'field' }, h('span', {}, o.label),
        h('input', { type: 'text', 'data-map': key, 'data-key': o.value, value: saved[o.value] ?? '' })));
    }
  }

  /**
   * Loads options fields in `x-depends` order, each wave in parallel. `settled` fields are
   * taken as done. A field whose dependency failed or has no value is skipped, so it
   * doesn't show "Choose … first" before the user had a chance to.
   */
  async function loadChoices(settled = new Set<string>()): Promise<void> {
    const done = new Set(settled);
    const skipped = new Set<string>();
    for (;;) {
      const wave = optionFields.filter((k) => !done.has(k) && !skipped.has(k) && optionDeps(k).every((d) => done.has(d) || skipped.has(d)));
      if (wave.length === 0) return;
      const ready = wave.filter((k) => {
        if (optionDeps(k).every((d) => done.has(d))) return true;
        skipped.add(k);
        return false;
      });
      const ok = await Promise.all(ready.map((k) => loadOptions(k)));
      const v = current();
      ready.forEach((k, i) => (ok[i] && (v[k] || schema.properties[k]!['x-map']) ? done : skipped).add(k));
    }
  }

  /** Options fields that depend, directly or not, on `key`. */
  const downstream = (key: string): Set<string> => {
    const out = new Set<string>();
    for (let grew = true; grew;) {
      grew = false;
      for (const k of optionFields) {
        if (!out.has(k) && optionDeps(k).some((d) => d === key || out.has(d))) { out.add(k); grew = true; }
      }
    }
    return out;
  };

  async function connect(granted: Promise<boolean>): Promise<void> {
    setConnection('busy', 'Connecting…');
    if (!(await granted)) { setConnection('error', `${BROWSER} needs access to your ${name} site. Click Connect and choose Allow.`); return; }
    const check = handler.checkConfig ? await handler.checkConfig(merged()) : { ok: true, message: 'Ready.' };
    if (!check.ok) { setConnection('error', friendly(new Error(check.message))); return; }
    for (const [k, v] of Object.entries(check.config ?? {})) {
      const el = form.elements.namedItem(k) as HTMLInputElement | null;
      if (el) el.value = String(v);
    }
    setConnection('ok', check.message);
    await loadChoices();
  }

  connectBtn.addEventListener('click', () => void connect(askAccess()));

  // ---- Fields ----

  const firstOptionsField = Object.entries(schema.properties).find(([, f]) => f['x-options'])?.[0];
  for (const [key, field] of Object.entries(schema.properties)) {
    if (key === firstOptionsField) {
      form.append(h('div', { class: 'field' }, h('span', {}, 'Connection'), connection,
        h('span', { class: 'help' }, 'Connect to check your details and load the choices below.')));
    }
    const id = `f-${o.prefix}-${key}`;
    const v = values[key] ?? field.default ?? '';
    const err = h('span', { class: 'error', 'aria-live': 'polite' });
    errors.set(key, err);
    let control: HTMLElement;
    if (field.type === 'boolean') {
      const box = h('label', { class: 'check', for: id },
        h('input', { type: 'checkbox', role: 'switch', name: key, id, checked: v === true }),
        h('span', {}, h('span', {}, field.title), field.description ? h('div', { class: 'help' }, field.description) : null));
      const wrap = h('div', { class: 'field' }, box, err);
      wrappers.set(key, wrap);
      form.append(wrap);
      continue;
    }
    if (field['x-map']) {
      const deps = (field['x-depends'] ?? []).filter((d) => optionFields.includes(d)).map((d) => schema.properties[d]!.title.toLowerCase());
      control = h('div', { class: 'map' }, h('span', { class: 'help' }, deps.length ? `Loaded after you choose the ${deps.join(' and ')}.` : 'Loaded after you connect.'));
    } else if (field.enum) {
      control = h('select', { name: key, id }, ...field.enum.map((o) => h('option', { value: String(o), selected: String(o) === String(v) }, String(o))));
    } else if (field['x-options']) {
      // A select from the start; its choices load after connecting.
      control = h('select', { name: key, id },
        v ? h('option', { value: String(v), selected: true }, `${String(v)} (saved)`) : h('option', { value: '' }, field['x-empty'] ?? 'Connect to load choices'));
    } else {
      control = h('input', {
        type: field.writeOnly ? 'password' : field.format === 'email' ? 'email' : field.format === 'uri' ? 'url' : 'text',
        name: key, id, value: String(v), autocomplete: field.writeOnly ? 'off' : undefined,
      });
    }
    let load: HTMLButtonElement | null = null;
    if (field['x-options']) {
      load = h('button', { type: 'button', class: 'btn sm', 'aria-label': `Load ${field.title} choices` }, 'Load');
      load.addEventListener('click', () => {
        const granted = askAccess();
        void granted.then((ok) => {
          if (ok) void loadOptions(key);
          else errors.get(key)!.textContent = `${BROWSER} needs access to your ${name} site. Click Load again and choose Allow.`;
        });
      });
      loadButtons.set(key, load);
    }
    const wrap = h('div', { class: 'field' },
      h('label', { for: id }, h('span', {}, field.title)),
      load ? h('div', { class: 'row' }, h('div', { style: 'flex:1;min-width:0' }, control), load) : control,
      field.description ? h('span', { class: 'help' }, field.description) : null,
      err);
    wrappers.set(key, wrap);
    form.append(wrap);
  }

  /** Fields shown only for some settings, e.g. the cloud ID for scoped tokens. */
  const applyVisibility = () => {
    const v = current();
    for (const [key, field] of Object.entries(schema.properties)) {
      const cond = field['x-show-if'];
      if (cond) wrappers.get(key)!.hidden = v[cond.field] !== cond.equals;
    }
  };
  applyVisibility();

  form.addEventListener('change', (e) => {
    const field = (e.target as HTMLInputElement).name;
    applyVisibility();
    if (connectionFields.has(field)) setConnection('idle', 'Not connected. Click Connect to check the new details.');
    // Choosing a project (say) loads what depends on it; everything else stays as it is.
    if (optionFields.includes(field) && current()[field]) {
      const below = downstream(field);
      void loadChoices(new Set(optionFields.filter((k) => !below.has(k))));
    }
  });

  const check: ConnectorForm['check'] = () => {
    const r = validateConfig(schema, merged());
    for (const [key, wrap] of wrappers) {
      const msg = r.ok ? '' : r.errors[key] ?? '';
      wrap.classList.toggle('invalid', !!msg);
      errors.get(key)!.textContent = msg;
    }
    if (!r.ok) return { ok: false };
    Object.assign(values, r.value);
    return { ok: true, ...splitSecrets(schema, r.value) };
  };

  if (!o.embedded) {
    form.append(h('div', { class: 'row' }, h('span', { class: 'spacer' }), h('button', { type: 'submit', class: 'btn primary' }, 'Save')), result);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const granted = askAccess();
      void (async () => {
        await granted;
        const r = check();
        if (!r.ok) { status(result, 'Fix the fields marked above.', false); return; }
        await o.onSave?.(r.plain, r.secrets);
        status(result, 'Saved.', true);
      })();
    });
  } else {
    // On a site's page, its Save bar saves the form; Enter shouldn't submit the page.
    form.addEventListener('submit', (e) => e.preventDefault());
  }

  // Saved connection details with access already granted: check the connection and fill the choices.
  if (connectionFields.size > 0 && [...connectionFields].every((k) => values[k] !== undefined && values[k] !== '')) {
    void chrome.permissions.contains({ origins: hostsFor(values) }).then((granted) => {
      if (granted) void connect(Promise.resolve(true));
      else setConnection('idle', `Not connected. Click Connect and allow access to your ${name} site.`);
    });
  }

  return { form, check, askAccess, hosts: () => hostsFor(current()) };
}

async function handlerSection(c: Connector): Promise<HTMLElement> {
  const { form } = await connectorForm(c, {
    prefix: c.name,
    values: { ...(await sync<Record<string, unknown>>(handlerKey(c.name))), ...(await local<Record<string, unknown>>(secretKey(c.name))) },
    onSave: async (plain, secrets) => {
      if (c.kind === 'destination') await pinDestinations();
      await chrome.storage.sync.set({ [handlerKey(c.name)]: plain });
      await chrome.storage.local.set({ [secretKey(c.name)]: secrets });
    },
  });
  return section(`handler-${c.name}`, c.title, h('div', { class: 'card' }, form));
}

/** Calls `fn` with a site's settings whenever they change, while the site is saved. */
function onSiteChange(origin: string, fn: (s: SiteSettings) => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    const c = changes[siteKey(origin)];
    if (area === 'sync' && c?.newValue) fn(migrateSite(c.newValue as SiteSettings));
  });
}

/** Turns a site's coding agent button on or off. */
async function setSiteAgent(origin: string, on: boolean): Promise<void> {
  const s = migrateSite((await sync<SiteSettings>(siteKey(origin))) ?? {});
  await chrome.storage.sync.set({ [siteKey(origin)]: { ...s, agent: on } });
}

/**
 * Sites without a pick use the only connected destination. Before a second one is connected,
 * they keep the first, so connecting Slack doesn't take Jira away from them.
 */
async function pinDestinations(): Promise<void> {
  const connected = await connectedDestinations();
  if (connected.length !== 1) return;
  const all = (await chrome.storage.sync.get(null)) as Record<string, unknown>;
  const set: Record<string, SiteSettings> = {};
  for (const [k, v] of Object.entries(all)) {
    if (!k.startsWith('site:')) continue;
    const s = migrateSite(v as SiteSettings);
    if (s.destination === undefined) set[k] = { ...s, destination: connected[0]! };
  }
  if (Object.keys(set).length) await chrome.storage.sync.set(set);
}

// ---- Destination pages ----

async function destinationSection(c: Connector): Promise<HTMLElement> {
  const sec = c.settings ? await handlerSection(c) : section(`handler-${c.name}`, c.title);
  const content = sec.querySelector('.sec-content')!;
  if (c.guide) content.prepend(c.guide());
  if (c.siteBlock) content.append(await destinationSites(c));
  return sec;
}

/** Every saved site that can use the connector, with its button switch and its block (e.g. pairing). */
async function destinationSites(c: Connector): Promise<HTMLElement> {
  const list = h('div', { class: 'stack' });
  const toSites = h('a', { href: '#sites', onclick: (e: Event) => { e.preventDefault(); reveal('sites'); } }, 'Sites');
  const render = async () => {
    const all = (await chrome.storage.sync.get(null)) as Record<string, unknown>;
    const origins = Object.keys(all).filter((k) => k.startsWith('site:')).map((k) => k.slice(5)).sort();
    const rows: HTMLElement[] = [];
    for (const origin of origins) {
      const block = await c.siteBlock!(origin);
      if (!block) continue;
      const s = migrateSite((all[siteKey(origin)] as SiteSettings | undefined) ?? {});
      const button = h('input', {
        type: 'checkbox', role: 'switch', checked: siteAgent(origin, s), 'data-dest-button': c.name,
        onchange: () => void setSiteAgent(origin, button.checked),
      });
      onSiteChange(origin, (next) => { button.checked = siteAgent(origin, next); });
      rows.push(h('div', { class: 'card dest-site', 'data-dest-site': origin },
        h('div', { class: 'dest-site-head' },
          h('span', { class: 'title' }, origin),
          h('label', { class: 'check' }, button, h('span', {}, `${c.label} button`))),
        block));
    }
    list.replaceChildren(...(rows.length ? rows : [h('div', { class: 'card muted' },
      `${c.noSites ?? `No site uses ${c.title} yet.`} Add a site on the `, toSites, ' page.')]));
  };
  // A site added or removed on the Sites page shows up here too.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && Object.entries(changes).some(([k, v]) => k.startsWith('site:') && (!v.oldValue || !v.newValue))) void render();
  });
  await render();
  return h('div', { class: 'stack' },
    h('h2', { class: 'sub-head' }, 'Your sites'),
    list);
}

// ---- Sites: a list, and a form in a dialog to add or edit one ----

const ENVS = ['dev', 'staging', 'prod'] as const;

const envBadge = (e?: string) => (e ? h('span', { class: `badge env-${e}` }, e) : null);

/** A labelled group of fields in the site form. */
const formGroup = (id: string, title: string, help: string, ...children: Array<Node | null>) =>
  h('section', { class: 'form-group', 'data-tab': id, 'data-title': title }, h('header', {}, h('h3', {}, title), h('p', { class: 'help' }, help)), ...children);

/** A modal dialog with a title, a scrolling body and a footer. Removed when closed. */
function modal(title: string, subtitle: string | null, body: Node, footer: Node[]): HTMLDialogElement {
  const titleId = `dlg-${++uid}`;
  const close = h('button', { type: 'button', class: 'btn sm ghost icon', 'aria-label': 'Close', onclick: () => d.close() }, '✕');
  const d = h('dialog', { class: 'dlg', 'aria-labelledby': titleId },
    h('header', { class: 'dlg-head' },
      h('div', {}, h('h2', { id: titleId }, title), subtitle ? h('p', { class: `muted small${subtitle.includes('://') ? ' mono' : ''}` }, subtitle) : null), close),
    h('div', { class: 'dlg-body' }, body),
    h('footer', { class: 'dlg-foot' }, ...footer));
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
  return d;
}

/** Asks before deleting a site's settings. */
function confirmDelete(origin: string): void {
  const d = modal('Delete this site?', null,
    h('p', {}, 'The settings for ', h('strong', { class: 'mono' }, origin), ' are removed. Notes already saved on it stay, and you can add the site again later.'),
    [h('span', { class: 'grow' }),
      h('button', { type: 'button', class: 'btn', onclick: () => d.close() }, 'Cancel'),
      h('button', {
        type: 'button', class: 'btn danger-fill', onclick: async () => {
          await chrome.storage.sync.remove(siteKey(origin));
          await chrome.storage.local.remove(DESTINATIONS.map((c) => siteSecretKey(origin, c.name)));
          await send({ type: 'sync-content-scripts' });
          d.close();
          showSitesList();
          flashSites(`Deleted ${origin}.`);
        },
      }, 'Delete site')]);
  d.classList.add('sm');
}

/**
 * On a site's page, under a destination with a connection: use the default connection (with this
 * site's overrides, such as its project), or one of its own for this site only.
 */
function ownConnection(c: Connector, s: SiteSettings, defaultReady: boolean, overrides: HTMLElement[], secrets: Record<string, unknown> | undefined) {
  const isOwn = !!s.ownConfig?.includes(c.name);
  const name = `conn-mode-${c.name}-${++uid}`;
  const useDefault = h('input', { type: 'radio', name, value: 'default', checked: !isOwn, 'data-mode': `${c.name}-default` });
  const useOwn = h('input', { type: 'radio', name, value: 'own', checked: isOwn, 'data-mode': `${c.name}-own` });
  const defaultBody = h('div', { class: 'mode-body' }, ...overrides);
  const ownBody = h('div', { class: 'mode-body' }, h('span', { class: 'help' }, 'Loading…'));
  let built: ConnectorForm | undefined;
  let building: Promise<void> | undefined;
  const build = () => building ??= (async () => {
    // A new one starts from the default connection, so only what differs needs changing.
    const values = isOwn
      ? { ...s.connectors?.[c.name], ...secrets }
      : { ...(await sync<Record<string, unknown>>(handlerKey(c.name))), ...(await local<Record<string, unknown>>(secretKey(c.name))) };
    built = await connectorForm(c, { values, prefix: `site-${c.name}`, embedded: true });
    const note = h('p', { class: 'help' }, `Filled in from the default ${c.title} connection. Change what's different for this site, then Connect.`);
    ownBody.replaceChildren(...(isOwn ? [built.form] : [note, built.form]));
  })();
  const sync_ = () => {
    defaultBody.hidden = !useDefault.checked;
    ownBody.hidden = !useOwn.checked;
    if (useOwn.checked) void build();
  };
  useDefault.addEventListener('change', sync_);
  useOwn.addEventListener('change', sync_);
  sync_();
  const el = h('div', { class: 'conn-modes', role: 'radiogroup', 'aria-label': `${c.title} connection` },
    h('label', { class: 'check' }, useDefault, h('span', {}, 'Default connection',
      h('div', { class: 'help' }, defaultReady ? `The ${c.title} connection set under Destinations${overrides.length ? ', with this site\'s settings below' : ''}.` : `Not set up yet under Destinations › ${c.title}.`))),
    defaultBody,
    h('label', { class: 'check' }, useOwn, h('span', {}, 'Own connection for this site',
      h('div', { class: 'help' }, `Another ${c.title} account, site or project, used only here. Its token stays on this computer.`))),
    ownBody);
  return { el, defaultEl: defaultBody, sync: sync_, mode: (): 'default' | 'own' => (useOwn.checked ? 'own' : 'default'), form: () => built };
}

/**
 * The form to add a site (no origin) or edit one. It saves on Save, writing only what
 * differs from the defaults, so a site keeps following defaults it was never given.
 */
async function openSiteForm(origin?: string, tab?: string): Promise<void> {
  const editing = origin !== undefined;
  const s: SiteSettings = editing ? migrateSite((await sync<SiteSettings>(siteKey(origin))) ?? {}) : {};
  const msg = h('div', { class: 'status grow', role: 'status' });

  // Site
  const address = h('input', { type: 'url', placeholder: 'https://staging.example.com or http://localhost:5173', 'aria-label': 'Site address', autocomplete: 'off' });
  const addressErr = h('span', { class: 'error', 'aria-live': 'polite' });
  const env = h('select', { 'aria-label': 'Environment' },
    h('option', { value: '' }, 'No label'), ...ENVS.map((e) => h('option', { value: e, selected: s.env === e }, e)));
  const current = () => (editing ? origin : originOf(address.value.trim()));

  // Where notes go: one destination (or none) and the coding agent, each with its per-site settings
  const connected = await connectedDestinations();
  let picksTouched = editing;
  /** A connector's per-site overrides, from its `siteSchema`. */
  const overrideInputs = (c: Connector) => Object.entries(c.siteSchema?.properties ?? {}).map(([key, field]) =>
    h('label', { class: 'field' }, h('span', {}, field.title),
      h('input', { type: 'text', value: String(s.connectors?.[c.name]?.[key] ?? ''), 'data-connector': c.name, 'data-key': key }),
      field.description ? h('span', { class: 'help' }, field.description) : null));
  const blockHolders = new Map<Connector, HTMLElement>();
  const radioName = `dest-${++uid}`;
  const picked = editing ? siteDestination(s, connected)?.name ?? '' : '';
  const siteSecrets = editing ? await chrome.storage.local.get(DESTINATIONS.map((c) => siteSecretKey(origin, c.name))) : {};
  const dests = [null, ...DESTINATIONS].map((c) => {
    const radio = h('input', { type: 'radio', name: radioName, value: c?.name ?? '', checked: (c?.name ?? '') === picked, 'data-destination': c?.name ?? '' });
    const overrides = c ? overrideInputs(c) : [];
    const own = c?.settings ? ownConnection(c, s, connected.includes(c.name), overrides, (siteSecrets as Record<string, Record<string, unknown>>)[siteSecretKey(origin ?? '', c.name)]) : null;
    const extras = h('div', { class: 'conn-body' }, ...(own ? [own.el] : overrides));
    const syncExtras = () => { extras.hidden = !radio.checked || (!overrides.length && !own); if (own && radio.checked) own.sync(); };
    const notConnected = c && !connected.includes(c.name) && !s.ownConfig?.includes(c.name) ? h('span', { class: 'chip-note' }, ' · not connected') : null;
    return {
      c, radio, extras, own, sync: syncExtras,
      el: h('div', { class: 'conn', 'data-conn': c?.name ?? 'none' },
        h('div', { class: 'conn-head' }, h('label', { class: 'check' }, radio, h('span', {}, c ? c.title : 'None', notConnected))), extras),
    };
  });
  const agentC = CONNECTORS.find((c) => c.kind === 'agent')!;
  const agentBox = h('input', { type: 'checkbox', role: 'switch', checked: editing && siteAgent(origin, s), 'data-handler': agentC.name });
  const agentOverrides = overrideInputs(agentC);
  const agentHolder = h('div', {});
  if (agentC.siteBlock) blockHolders.set(agentC, agentHolder);
  const agentExtras = h('div', { class: 'conn-body' }, ...agentOverrides, agentHolder);
  const syncAgent = () => { agentExtras.hidden = !agentBox.checked || (!agentOverrides.length && !agentHolder.childElementCount); };
  agentBox.addEventListener('change', () => { picksTouched = true; syncAgent(); });
  const syncAll = () => { for (const d of dests) d.sync(); syncAgent(); };
  for (const d of dests) d.radio.addEventListener('change', () => { picksTouched = true; syncAll(); });
  /** Overrides to save: the picked destination's and the agent's. */
  const pickedOverrides = () => [...dests.filter((d) => d.c && d.radio.checked).map((d) => ({ c: d.c!, el: d.own?.defaultEl ?? d.extras })), { c: agentC, el: agentExtras }];
  /** Per-site blocks (e.g. pairing) follow the address; new sites get the default picks for it. */
  const refreshForOrigin = async () => {
    const o = current();
    if (!editing) addressErr.textContent = '';
    if (!picksTouched) {
      const auto = siteDestination({}, connected)?.name ?? '';
      for (const d of dests) d.radio.checked = (d.c?.name ?? '') === auto;
      agentBox.checked = !!o && siteAgent(o, {});
    }
    for (const [c, holder] of blockHolders) holder.replaceChildren(...(o ? [await c.siteBlock!(o)].filter((b): b is HTMLElement => !!b) : []));
    syncAll();
  };
  address.addEventListener('change', () => void refreshForOrigin());

  // Capture
  const shots = h('input', { type: 'checkbox', role: 'switch', checked: s.screenshots !== false, 'data-site-field': 'screenshots' });
  const auto = h('input', { type: 'checkbox', role: 'switch', checked: !!s.autoLoad, 'data-site-field': 'autoLoad' });
  // Flows: video, or video and the page's DOM. A replay holds the page's text, so not without screenshots.
  const flowMode = h('select', { 'data-site-field': 'flowReplay', 'aria-label': 'Flow recording' },
    h('option', { value: 'video', selected: s.flowReplay !== true }, 'Video'),
    h('option', { value: 'replay', selected: s.flowReplay === true }, 'Video + replay'));
  const flowHelp = h('span', { class: 'help' });
  const keepReplay = h('input', { type: 'checkbox', role: 'switch', checked: s.keepReplay === true && s.screenshots !== false, 'data-site-field': 'keepReplay' });
  const syncFlowMode = () => {
    flowMode.disabled = !shots.checked;
    keepReplay.disabled = !shots.checked;
    if (!shots.checked) { flowMode.value = 'video'; keepReplay.checked = false; }
    // Firefox can't capture a tab: its flows are always a replay of the page, with no choice to make.
    flowHelp.textContent = __FIREFOX__
      ? shots.checked
        ? 'Firefox can\'t record video, so a flow is a replay of the page: a file anyone can open in a browser, and what was clicked and what changed for coding agents. Typed values are masked.'
        : 'Flows need Attach screenshots on in Firefox: a flow is a replay, and a replay holds the page\'s text.'
      : shots.checked
        ? 'Video + replay also records the page itself: a replay file anyone can open in a browser, and what was clicked and what changed for coding agents. Typed values are masked. Testers can still pick per recording.'
        : 'Replay needs Attach screenshots on: a replay holds the page\'s text.';
  };
  shots.addEventListener('change', syncFlowMode);
  syncFlowMode();

  // Build version
  const build = s.build ?? { kind: 'none' };
  const kind = h('select', { 'aria-label': 'Build version source' },
    ...([['none', 'Not configured'], ['meta', '<meta> tag'], ['global', 'Global variable'], ['url', 'URL']] as const)
      .map(([v, l]) => h('option', { value: v, selected: build.kind === v }, l)));
  const value = h('input', { type: 'text', 'aria-label': 'Build version location', value: build.value ?? '' });
  const field = h('input', { type: 'text', 'aria-label': 'JSON field', placeholder: 'JSON field, e.g. commit', value: build.field ?? '' });
  const showBuild = () => {
    value.hidden = kind.value === 'none';
    field.hidden = kind.value !== 'url';
    value.placeholder = { none: '', meta: 'Meta name, e.g. app-version', global: 'Path, e.g. __APP__.commit', url: 'Address, e.g. /version.json' }[kind.value] ?? '';
  };
  kind.addEventListener('change', showBuild);
  showBuild();

  // From your app
  const keepParams = h('input', { type: 'text', placeholder: 'e.g. tab, variant', 'data-site-field': 'keepParams', value: (s.keepParams ?? []).join(', ') });
  const pageValues = h('textarea', { rows: 3, placeholder: 'Role = window.__USER__.role\nExperiment = meta experiment', 'data-site-field': 'pageValues', value: s.pageValues ?? '' });

  // Linked sites are set on their own page; the form says which, with a link there.
  const linkedNow = editing ? linkedOrigins(origin, await chrome.storage.sync.get(null)) : [];
  const toLinks = h('a', { href: '#links', onclick: (e: Event) => { e.preventDefault(); showSitesList(); reveal('links'); } }, 'Linked sites');

  const form = h('form', { class: 'site-form', novalidate: true, ...(editing ? { 'data-origin': origin } : {}) },
    formGroup('site', 'Site', 'Which site this is, and the label its notes carry.',
      editing ? null : h('label', { class: 'field' }, h('span', {}, 'Address'), address, addressErr,
        h('span', { class: 'help' }, 'Its origin, such as https://staging.example.com. Every page on it shares these settings.')),
      h('label', { class: 'field' }, h('span', {}, 'Environment'), env,
        h('span', { class: 'help' }, 'Shown on the toolbar and sent with each note, e.g. as a Jira label.'))),
    formGroup('destination', 'Where notes go', 'The one place this site\'s notes are sent, from the destinations you connected. Copy is always on.',
      h('div', { class: 'conns', role: 'radiogroup', 'aria-label': 'Destination' }, ...dests.map((d) => d.el)),
      connected.length ? null : h('p', { class: 'help' }, 'No destination is connected yet. Connect Jira, Azure DevOps, Linear, GitHub, GitLab, ClickUp or Slack under Destinations.')),
    formGroup('agent', 'Coding agent', 'For developers: notes can also go to your coding agent, as well as the destination.',
      h('div', { class: 'conn', 'data-conn': agentC.name },
        h('div', { class: 'conn-head' }, h('label', { class: 'check' }, agentBox, h('span', {}, 'Send to your coding agent'))), agentExtras)),
    formGroup('linked', 'Linked sites', 'The same app elsewhere, such as your localhost and staging: each shows the other\'s notes on the same pages.',
      h('p', { class: 'help', 'data-site-field': 'linked' }, linkedNow.length ? `Linked with ${linkedNow.join(', ')}. ` : 'Not linked to other sites. ',
        linkedNow.length ? 'Change it on ' : 'Link it on ', toLinks, '.')),
    formGroup('capture', 'Capture', 'What the extension takes from the page, and when it starts.',
      h('label', { class: 'check' }, shots, h('span', {}, 'Attach screenshots', h('div', { class: 'help' }, 'Turn off for pages that show real customer data.'))),
      h('label', { class: 'check' }, auto, h('span', {}, 'Show pins without a click', h('div', { class: 'help' }, `Asks ${BROWSER} for access to this site.`))),
      __FIREFOX__ ? h('div', { class: 'field' }, h('span', {}, 'Flow recording'), h('strong', { 'data-flow-mode': 'replay' }, 'Replay of the page (no video)'), flowHelp) : h('label', { class: 'field' }, h('span', {}, 'Flow recording'), flowMode, flowHelp),
      h('label', { class: 'check' }, keepReplay, h('span', {}, 'Keep the last 3 minutes', h('div', { class: 'help' },
        'While the toolbar is on a page, keep a replay of the last 3 minutes in this browser (no video). After an issue shows up, open Replay in the ' + PANEL + ', pick the moments and send them like a flow. Typed values are masked; paused in background tabs and on very large or very busy pages. Needs Attach screenshots.')))),
    formGroup('build', 'Build version', 'Where the page exposes its commit or version. Without it, tickets carry the URL and capture time.',
      h('div', { class: 'build-row' }, kind, value), field),
    formGroup('app', 'From your app', 'Values from the URL and the page that notes keep.',
      h('label', { class: 'field' }, h('span', {}, 'URL parameters to keep'), keepParams,
        h('span', { class: 'help' }, 'Comma separated. Notes drop every other parameter.')),
      h('label', { class: 'field' }, h('span', {}, 'Values from the page'), pageValues,
        h('span', { class: 'help' }, 'One per line: Label = window.path or Label = meta name.'))));

  const save = () => {
    const o = current();
    if (!o) { addressErr.textContent = 'Enter an http or https address.'; view.select('site'); address.focus(); return; }
    const pickedDest = dests.find((d) => d.radio.checked);
    const ownForm = pickedDest?.own?.mode() === 'own' ? pickedDest.own.form() : undefined;
    if (pickedDest?.own?.mode() === 'own' && !ownForm) { status(msg, 'The connection form is still loading. Try again in a moment.', false); return; }
    const ownCheck = ownForm?.check();
    if (ownCheck && !ownCheck.ok) { view.select('destination'); status(msg, `Fix the ${pickedDest!.c!.title} fields marked on Where notes go.`, false); return; }
    // Chrome only asks for access during the click, so before any await: this site, and the site's own connection.
    const hosts = [...(auto.checked && !s.autoLoad ? [hostPattern(o)] : []), ...(ownForm?.hosts() ?? [])];
    const ask = hosts.length ? requestOrigins(hosts) : Promise.resolve(true);
    void ask.then(async (granted) => {
      if (!granted) { status(msg, ownForm ? `${BROWSER} needs access to this site and to ${pickedDest!.c!.title} to save. Click Save and choose Allow.` : `${BROWSER} needs access to this site to show pins without a click.`, false); return; }
      const stored = await sync<SiteSettings>(siteKey(o));
      if (!editing && stored) { addressErr.textContent = 'This site is already in your list. Use Edit on its row instead.'; view.select('site'); address.focus(); return; }
      const cur = migrateSite(stored ?? {});
      const next: SiteSettings = { ...cur };
      /** Sets a field, or leaves it out when it's the default and wasn't set before. */
      const put = <K extends keyof SiteSettings>(k: K, v: SiteSettings[K], isDefault: boolean) => {
        if (isDefault && !(k in cur)) delete next[k]; else next[k] = v;
      };
      if (env.value) next.env = env.value as Env; else delete next.env;
      const dest = dests.find((d) => d.radio.checked)?.c?.name ?? null;
      put('destination', dest, dest === (siteDestination({}, connected)?.name ?? null));
      put('agent', agentBox.checked, agentBox.checked === siteAgent(o, {}));
      const overrides: Record<string, Record<string, unknown>> = { ...cur.connectors };
      // The picked destination's own connection, or back to the default one with just this site's overrides.
      const ownNames = new Set(cur.ownConfig ?? []);
      const secretsSet: Record<string, unknown> = {};
      const secretsGone: string[] = [];
      if (pickedDest?.c && pickedDest.own) {
        const name = pickedDest.c.name;
        if (ownCheck?.ok) {
          ownNames.add(name);
          overrides[name] = ownCheck.plain;
          secretsSet[siteSecretKey(o, name)] = ownCheck.secrets;
        } else if (ownNames.delete(name)) {
          const keep = Object.keys(pickedDest.c.siteSchema?.properties ?? {});
          overrides[name] = Object.fromEntries(Object.entries(overrides[name] ?? {}).filter(([k]) => keep.includes(k)));
          secretsGone.push(siteSecretKey(o, name));
        }
      }
      if (ownNames.size) next.ownConfig = [...ownNames]; else delete next.ownConfig;
      for (const k of pickedOverrides().filter((x) => !(ownCheck?.ok && x.c === pickedDest?.c))) {
        const inputs = [...k.el.querySelectorAll<HTMLInputElement>('input[data-key]')];
        if (!inputs.length) continue;
        const mine = { ...overrides[k.c.name] };
        for (const i of inputs) if (i.value.trim()) mine[i.dataset.key!] = i.value.trim(); else delete mine[i.dataset.key!];
        if (Object.keys(mine).length || overrides[k.c.name]) overrides[k.c.name] = mine;
      }
      put('connectors', overrides, Object.keys(overrides).length === 0);
      put('screenshots', shots.checked, shots.checked);
      put('autoLoad', auto.checked, !auto.checked);
      const replay = shots.checked && flowMode.value === 'replay';
      put('flowReplay', replay, !replay);
      const keep = shots.checked && keepReplay.checked;
      put('keepReplay', keep, !keep);
      const b: BuildSource = { kind: kind.value as BuildSource['kind'], ...(value.value.trim() && kind.value !== 'none' ? { value: value.value.trim() } : {}), ...(field.value.trim() && kind.value === 'url' ? { field: field.value.trim() } : {}) };
      put('build', b, b.kind === 'none');
      const params = keepParams.value.split(',').map((x) => x.trim()).filter(Boolean);
      put('keepParams', params, params.length === 0);
      if (pageValues.value.trim()) next.pageValues = pageValues.value.trim(); else delete next.pageValues;
      await chrome.storage.sync.set({ [siteKey(o)]: next });
      if (Object.keys(secretsSet).length) await chrome.storage.local.set(secretsSet);
      if (secretsGone.length) await chrome.storage.local.remove(secretsGone);
      if (!!next.autoLoad !== !!cur.autoLoad) await send({ type: 'sync-content-scripts' });
      showSitesList();
      flashSites(editing ? `Saved ${o}.` : `Added ${o}.`);
    });
  };
  form.addEventListener('submit', (e) => { e.preventDefault(); save(); });
  address.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); void refreshForOrigin().then(save); } });

  await refreshForOrigin();
  const view = showSitePage({
    origin, form, tab, env: s.env,
    footer: [msg, h('button', { type: 'button', class: 'btn', onclick: () => showSitesList() }, 'Cancel'),
      h('button', { type: 'button', class: 'btn primary', onclick: save }, editing ? 'Save changes' : 'Add site')],
  });
  if (!editing) address.focus();
}

// ---- The site page: a breadcrumb, a tab per part of the site's settings, and Save ----

/** The Sites section's two views, set up by `sitesSection`. */
const sitesView = { list: [] as HTMLElement[], page: h('div', { class: 'site-page', hidden: true }) };

/** Back to the list of sites. */
function showSitesList(): void {
  sitesView.page.hidden = true;
  sitesView.page.replaceChildren();
  for (const el of sitesView.list) el.hidden = false;
  if (location.hash.slice(1).startsWith('sites/')) history.pushState(null, '', `${location.search}#sites`);
  document.title = 'Sites · Agentic UI settings';
}

/** The site page's address: `#sites/<origin>/<tab>`, or `#sites/new`. */
const siteHash = (origin: string | undefined, tab: string) => (origin ? `sites/${encodeURIComponent(origin)}/${tab}` : 'sites/new');

/** Shows a site's settings as a page: its form's groups become tabs. */
function showSitePage(o: { origin: string | undefined; form: HTMLFormElement; tab?: string; env?: string; footer: Node[] }): { select(tab: string): void } {
  const groups = [...o.form.querySelectorAll<HTMLElement>(':scope > .form-group')];
  const tabs = groups.map((g) => {
    const id = g.dataset.tab!;
    g.id = `site-panel-${id}`;
    g.setAttribute('role', 'tabpanel');
    g.setAttribute('aria-labelledby', `site-tab-${id}`);
    g.querySelector(':scope > header h3')?.remove();
    return h('button', {
      type: 'button', role: 'tab', class: 'tab', id: `site-tab-${id}`, 'aria-controls': g.id, 'data-tab': id,
      onclick: () => select(id),
      onkeydown: (e: KeyboardEvent) => {
        const i = groups.indexOf(g);
        const next = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? groups.length - 1 : -1;
        if (next < 0 && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        const to = groups[(next + groups.length) % groups.length]!.dataset.tab!;
        select(to);
        tabs.find((t) => t.dataset.tab === to)?.focus();
      },
    }, g.dataset.title!);
  });
  const select = (id: string) => {
    const known = groups.some((g) => g.dataset.tab === id) ? id : groups[0]!.dataset.tab!;
    for (const g of groups) g.hidden = g.dataset.tab !== known;
    for (const t of tabs) { const on = t.dataset.tab === known; t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; }
    tabs.find((t) => t.dataset.tab === known)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const hash = siteHash(o.origin, known);
    if (location.hash.slice(1) !== hash) {
      // Opening a site adds a step to the history (Back returns to the list); switching tabs doesn't.
      if (location.hash.slice(1).startsWith('sites/')) history.replaceState(null, '', `${location.search}#${hash}`);
      else history.pushState(null, '', `${location.search}#${hash}`);
    }
  };
  const back = h('a', { href: '#sites', onclick: (e: Event) => { e.preventDefault(); showSitesList(); } }, 'Sites');
  const name = o.origin ?? 'New site';
  sitesView.page.replaceChildren(
    h('nav', { class: 'crumbs', 'aria-label': 'Breadcrumb' },
      h('ol', {}, h('li', {}, back), h('li', { 'aria-current': 'page' }, name))),
    h('div', { class: 'site-page-head' },
      h('h1', { class: 'sec-head', tabindex: -1 }, name),
      o.env ? envBadge(o.env as Env) : null,
      h('span', { class: 'grow' }),
      o.origin ? h('button', { type: 'button', class: 'btn sm ghost danger', onclick: () => confirmDelete(o.origin!) }, 'Delete site') : null),
    h('div', { class: 'tabs site-tabs', role: 'tablist', 'aria-label': 'Site settings' }, ...tabs),
    o.form,
    h('div', { class: 'site-page-foot' }, ...o.footer));
  for (const el of sitesView.list) el.hidden = true;
  sitesView.page.hidden = false;
  document.title = `${name} · Agentic UI settings`;
  select(o.tab ?? 'site');
  window.scrollTo({ top: 0 });
  return { select };
}

const sitesMsg = h('span', { class: 'status', role: 'status' });
let sitesMsgTimer: ReturnType<typeof setTimeout> | undefined;
function flashSites(text: string): void {
  status(sitesMsg, text, true);
  clearTimeout(sitesMsgTimer);
  sitesMsgTimer = setTimeout(() => { sitesMsg.textContent = ''; }, 3500);
}

/** One row of the list: the site, what's on, and its actions. */
async function siteRow(origin: string, s: SiteSettings, connected: string[], linked: string[]): Promise<HTMLElement> {
  const on = siteConnectors(origin, s, connected).filter((c) => c.kind !== 'copy');
  const chips = await Promise.all(on.map(async (c) => {
    const st = await c.siteStatus?.get(origin);
    return h('span', { class: `chip${st && !st.ok ? ' warn' : ''}` }, c.title, st ? h('span', { class: 'chip-note' }, `· ${st.text}`) : null);
  }));
  const flags = [s.screenshots === false ? 'No screenshots' : null, s.autoLoad ? 'Pins without a click' : null, s.flowReplay && s.screenshots !== false ? 'Flows with replay' : null, s.keepReplay && s.screenshots !== false ? 'Keeps the last 3 minutes' : null,
    linked.length ? `Linked with ${linked.map((o) => o.replace(/^https?:\/\//, '')).join(', ')}` : null,
    ...(s.ownConfig ?? []).map((n) => `Own ${connector(n)?.title ?? n} connection`)].filter((x): x is string => !!x);
  return h('div', { class: 'site-row', role: 'listitem', 'data-site-row': origin },
    h('div', { class: 'site-main' },
      h('button', { type: 'button', class: 'site-name', title: `Edit ${origin}`, onclick: () => reveal(siteHash(origin, 'site')) }, origin),
      envBadge(s.env)),
    h('div', { class: 'site-meta' },
      ...(chips.length ? chips : [h('span', { class: 'muted small' }, 'No destination')]),
      ...flags.map((f) => h('span', { class: 'flag' }, f))),
    h('div', { class: 'site-actions' },
      h('button', { type: 'button', class: 'btn sm', 'aria-label': `Edit ${origin}`, onclick: () => reveal(siteHash(origin, 'site')) }, 'Edit'),
      h('button', { type: 'button', class: 'btn sm ghost danger', 'aria-label': `Delete ${origin}`, onclick: () => confirmDelete(origin) }, 'Delete')));
}

async function sitesSection(): Promise<HTMLElement> {
  // Opened from a page's toolbar: make sure that site is saved, and open its form.
  const fromPage = originOf(new URLSearchParams(location.search).get('site') ?? undefined);
  if (fromPage && !(await sync<SiteSettings>(siteKey(fromPage)))) await chrome.storage.sync.set({ [siteKey(fromPage)]: {} });

  const list = h('div', { class: 'card site-list', role: 'list', 'aria-label': 'Sites' });
  const addBtn = () => h('button', { type: 'button', class: 'btn primary', onclick: () => reveal(siteHash(undefined, 'site')) }, '+ Add site');
  const render = async () => {
    const [all, connected] = await Promise.all([chrome.storage.sync.get(null) as Promise<Record<string, unknown>>, connectedDestinations()]);
    const origins = Object.keys(all).filter((k) => k.startsWith('site:')).map((k) => k.slice(5)).sort();
    if (!origins.length) {
      list.replaceChildren(h('div', { class: 'empty' },
        h('strong', {}, 'No sites yet'),
        h('p', { class: 'muted' }, 'Add the site you want to annotate, such as your staging site or http://localhost:5173.'),
        addBtn()));
      return;
    }
    list.replaceChildren(
      h('div', { class: 'site-row head', 'aria-hidden': 'true' }, h('span', {}, 'Site'), h('span', {}, 'Sends to'), h('span', {})),
      ...(await Promise.all(origins.map((o) => siteRow(o, migrateSite(all[siteKey(o)] as SiteSettings), connected, linkedOrigins(o, all))))));
  };
  // Saved here, on a destination page or by an import: the list follows.
  chrome.storage.onChanged.addListener((changes) => {
    if (Object.keys(changes).some((k) => k.startsWith('site:') || k === LINKS_KEY || k.startsWith('handler:') || k.startsWith('secret:handler:') || CONNECTORS.some((c) => c.siteStatus?.changesWith(k)))) void render();
  });
  await render();
  // `?site=` (opened from a page's toolbar): that site's page, unless the address already names one.
  if (fromPage && !location.hash.slice(1).startsWith('sites/')) history.replaceState(null, '', `${location.search}#${siteHash(fromPage, 'site')}`);

  const sec = section('sites', 'Sites',
    h('p', { class: 'muted' }, 'Each site you annotate, with its environment, where its notes go and what they take from it.'),
    list);
  sec.querySelector('.sec-top')!.append(sitesMsg, addBtn());
  sitesView.list = [sec.querySelector<HTMLElement>('.sec-top')!, sec.querySelector<HTMLElement>('.sec-content')!];
  sec.append(sitesView.page);
  return sec;
}

// ---- Linked sites ----

/**
 * Moves links kept the old way (a site's "Also show notes filed on" and its app path) into
 * link groups, so this page is the one place they're set.
 */
async function moveOldLinks(): Promise<void> {
  const all = (await chrome.storage.sync.get(null)) as Record<string, unknown>;
  const old = Object.entries(all).filter(([k, v]) => k.startsWith('site:') && ((v as SiteSettings).teamFrom || (v as SiteSettings).basePath !== undefined));
  if (!old.length) return;
  const groups = mergeGroups(linkGroups(all)).map((g, i) => ({ ...g, id: g.id.startsWith('site:') ? `group-${Date.now()}-${i}` : g.id }));
  const set: Record<string, unknown> = {};
  for (const [k, v] of old) {
    const { teamFrom: _from, basePath, ...rest } = v as SiteSettings;
    const o = k.slice(5);
    const g = groups.find((x) => x.sites.includes(o));
    if (g && normBase(basePath)) g.paths = { ...g.paths, [o]: normBase(basePath) };
    set[k] = rest;
  }
  set[LINKS_KEY] = groups;
  await chrome.storage.sync.set(set);
}

async function linksSection(): Promise<HTMLElement> {
  await moveOldLinks();
  const msg = h('span', { class: 'status', role: 'status' });
  let msgTimer: ReturnType<typeof setTimeout> | undefined;
  const flash = (text: string) => { status(msg, text, true); clearTimeout(msgTimer); msgTimer = setTimeout(() => { msg.textContent = ''; }, 3500); };
  const known = h('datalist', { id: 'known-sites' });
  const list = h('div', { class: 'link-groups' });
  /** Cards not saved yet, kept across redraws. */
  const drafts: HTMLElement[] = [];

  const saved = async () => storedGroups(await sync(LINKS_KEY));
  const write = async (groups: LinkGroup[]) => {
    await chrome.storage.sync.set({ [LINKS_KEY]: groups });
  };

  /** One group as a card: its name, its sites with their app paths, Save and Delete. */
  const card = (g: LinkGroup | null): HTMLElement => {
    const id = g?.id ?? `group-${Date.now()}-${uid++}`;
    const name = h('input', { type: 'text', placeholder: 'App name, e.g. Invoices', 'aria-label': 'App name', autocomplete: 'off', value: g?.name ?? '' });
    const rows = h('div', { class: 'link-sites' },
      h('div', { class: 'cols', 'aria-hidden': 'true' }, h('span', {}, 'Site'), h('span', {}, 'App path'), h('span', {})));
    const err = h('span', { class: 'error', 'aria-live': 'polite' });
    const entries: Array<{ address: HTMLInputElement; path: HTMLInputElement; parts: HTMLElement[] }> = [];
    const addRow = (origin = '', path = '') => {
      const address = h('input', { type: 'url', list: 'known-sites', placeholder: entries.length ? 'https://staging.example.com' : 'http://localhost:5173', 'aria-label': 'Site address', autocomplete: 'off', value: origin });
      const p = h('input', { type: 'text', class: 'path', placeholder: '/ (root)', 'aria-label': 'App path', autocomplete: 'off', value: path });
      const entry = { address, path: p, parts: [] as HTMLElement[] };
      const remove = h('button', {
        type: 'button', class: 'btn sm ghost icon', 'aria-label': 'Remove this site', title: 'Remove',
        onclick: () => {
          if (entries.length > 2) { entry.parts.forEach((x) => x.remove()); entries.splice(entries.indexOf(entry), 1); } else { address.value = ''; p.value = ''; }
          err.textContent = '';
        },
      }, '✕');
      entry.parts = [address, p, remove];
      entries.push(entry);
      rows.append(...entry.parts);
      return address;
    };
    for (const o of g?.sites ?? ['', '']) addRow(o, g?.paths?.[o] ?? '');

    const el = h('div', { class: 'card link-group', 'data-group': id });
    const save = async () => {
      err.textContent = '';
      const filled = entries.filter((e) => e.address.value.trim());
      const bad = filled.find((e) => !originOf(e.address.value.trim()));
      if (bad) { err.textContent = `"${bad.address.value.trim()}" isn't an http or https address.`; bad.address.focus(); return; }
      const sites = filled.map((e) => originOf(e.address.value.trim())!);
      const twice = sites.find((o, i) => sites.indexOf(o) !== i);
      if (twice) { err.textContent = `${twice} is in the list twice.`; return; }
      if (sites.length < 2) { err.textContent = 'Add at least two sites to link.'; (entries.find((e) => !e.address.value.trim())?.address ?? entries[0]!.address).focus(); return; }
      const groups = await saved();
      const elsewhere = groups.find((x) => x.id !== id && x.sites.some((o) => sites.includes(o)));
      if (elsewhere) {
        const o = elsewhere.sites.find((x) => sites.includes(x))!;
        err.textContent = `${o} is already linked${elsewhere.name ? ` in ${elsewhere.name}` : ' in another group'}. Remove it there first.`;
        return;
      }
      const paths = Object.fromEntries(filled.map((e) => [originOf(e.address.value.trim())!, normBase(e.path.value)] as const).filter(([, p]) => !!p));
      const next: LinkGroup = { id, name: name.value.trim(), sites, ...(Object.keys(paths).length ? { paths } : {}) };
      const i = groups.findIndex((x) => x.id === id);
      if (i >= 0) groups[i] = next; else groups.push(next);
      const draft = drafts.indexOf(el);
      if (draft >= 0) drafts.splice(draft, 1);
      await write(groups);
      flash(`Saved${next.name ? ` ${next.name}` : ''}. Reload open tabs on these sites to see each other's notes.`);
    };
    const del = async () => {
      const draft = drafts.indexOf(el);
      if (draft >= 0) { drafts.splice(draft, 1); el.remove(); if (!list.querySelector('.link-group')) void render(); return; }
      const d = modal('Unlink these sites?', null,
        h('p', {}, 'Each site stops showing the others\' notes. The sites, their settings and their notes stay.'),
        [h('span', { class: 'grow' }),
          h('button', { type: 'button', class: 'btn', onclick: () => d.close() }, 'Cancel'),
          h('button', {
            type: 'button', class: 'btn danger-fill', onclick: async () => {
              await write((await saved()).filter((x) => x.id !== id));
              d.close();
              flash('Unlinked.');
            },
          }, 'Unlink')]);
      d.classList.add('sm');
    };
    el.append(
      h('div', { class: 'link-group-head' }, name),
      rows,
      h('button', { type: 'button', class: 'btn sm url-add', onclick: () => addRow().focus() }, '+ Add another site'),
      h('p', { class: 'help' }, 'App path: only where the app doesn\'t start at the root, as on GitHub Pages (/my-app). Pages then line up by their path inside the app.'),
      h('div', { class: 'link-group-foot' }, err, h('span', { class: 'grow' }),
        h('button', { type: 'button', class: 'btn sm ghost danger', onclick: () => void del() }, g ? 'Unlink' : 'Cancel'),
        h('button', { type: 'button', class: 'btn primary', onclick: () => void save() }, 'Save')));
    return el;
  };

  const newGroup = () => {
    const el = card(null);
    drafts.push(el);
    list.querySelector('.empty')?.remove();
    list.append(el);
    el.querySelector<HTMLInputElement>('input[aria-label="Site address"]')?.focus();
  };
  const addBtn = () => h('button', { type: 'button', class: 'btn primary', onclick: newGroup }, '+ Link sites');

  const render = async () => {
    const all = (await chrome.storage.sync.get(null)) as Record<string, unknown>;
    known.replaceChildren(...Object.keys(all).filter((k) => k.startsWith('site:')).map((k) => h('option', { value: k.slice(5) })));
    const groups = storedGroups(all[LINKS_KEY]);
    if (!groups.length && !drafts.length) {
      list.replaceChildren(h('div', { class: 'card' }, h('div', { class: 'empty' },
        h('strong', {}, 'No linked sites yet'),
        h('p', { class: 'muted' }, 'Link your localhost with the staging site your testers use. Notes made on either one show on the same pages of the other.'),
        addBtn())));
      return;
    }
    list.replaceChildren(...groups.map(card), ...drafts);
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && (LINKS_KEY in changes || Object.keys(changes).some((k) => k.startsWith('site:')))) void render();
  });
  await render();

  const sec = section('links', 'Linked sites',
    h('p', { class: 'muted' }, 'The same app in different places, such as your localhost, staging and production. Every site in a group shows the others\' notes from this browser and their Jira, Azure DevOps, Linear, GitHub, GitLab or ClickUp tickets, on the same pages.'),
    known, list);
  sec.querySelector('.sec-top')!.append(msg, addBtn());
  return sec;
}

// ---- Details in tickets and reports ----

async function detailsSection(): Promise<HTMLElement> {
  const current = await detailSettings();
  const boxes = new Map<DetailKey, HTMLInputElement>();
  const syncers: Array<() => void> = [];

  const total = h('span', { class: 'detail-total' });
  const msg = h('span', { class: 'status', role: 'status' });
  let msgTimer: ReturnType<typeof setTimeout> | undefined;
  const reset = h('button', {
    type: 'button', class: 'btn sm',
    onclick: () => { for (const [k, b] of boxes) b.checked = DEFAULT_DETAILS[k]; void save(); },
  }, 'Reset to defaults');

  /** Counts, group switches and the reset button, from the boxes. */
  const refresh = () => {
    const on = [...boxes.values()].filter((b) => b.checked).length;
    total.textContent = `${on} of ${boxes.size} details on`;
    reset.disabled = [...boxes].every(([k, b]) => b.checked === DEFAULT_DETAILS[k]);
    for (const s of syncers) s();
  };
  const save = async () => {
    refresh();
    try {
      await chrome.storage.sync.set({ [DETAILS_KEY]: Object.fromEntries([...boxes].map(([k, b]) => [k, b.checked])) });
      status(msg, 'Saved. New notes include what\'s on.', true);
    } catch (e) {
      status(msg, `Not saved: ${e instanceof Error ? e.message : String(e)}`, false);
    }
    clearTimeout(msgTimer);
    if (msg.classList.contains('ok')) msgTimer = setTimeout(() => { msg.textContent = ''; }, 3000);
  };

  const groups = DETAIL_GROUPS.map((g, i) => {
    const items = g.options.map((o) => {
      const id = `detail-${o.key}`;
      const box = h('input', { type: 'checkbox', role: 'switch', id, checked: current[o.key], 'data-detail': o.key, onchange: () => void save() });
      boxes.set(o.key, box);
      return h('label', { class: 'detail', for: id }, box,
        h('span', { class: 'name' }, o.title, o.default ? null : h('span', { class: 'badge' }, 'Off by default')),
        h('code', { class: 'ex' }, o.example),
        o.help ? h('span', { class: 'help' }, o.help) : null);
    });
    // One switch for the group: on when all are, mixed when some are.
    const titleId = `detail-group-${i}`;
    const all = h('input', {
      type: 'checkbox', 'aria-labelledby': titleId, 'aria-describedby': `${titleId}-count`,
      onchange: () => { for (const o of g.options) boxes.get(o.key)!.checked = all.checked; void save(); },
    });
    const count = h('span', { class: 'count', id: `${titleId}-count` });
    syncers.push(() => {
      const on = g.options.filter((o) => boxes.get(o.key)!.checked).length;
      all.checked = on === g.options.length;
      all.indeterminate = on > 0 && on < g.options.length;
      count.textContent = `${on} of ${g.options.length}`;
    });
    // "the Sites page" links to it.
    const help = g.help.includes('Sites page')
      ? [g.help.split('Sites page')[0], h('a', { href: '#sites', onclick: (e: Event) => { e.preventDefault(); reveal('sites'); } }, 'Sites page'), g.help.split('Sites page')[1]]
      : [g.help];
    return h('div', { class: 'detail-group' },
      h('header', {},
        h('label', { class: 'group-switch' }, all,
          h('span', {}, h('h3', { id: titleId }, g.title), h('span', { class: 'help' }, ...help))),
        count),
      h('div', { class: 'detail-list' }, ...items));
  });
  refresh();

  return section('details', 'Details in tickets and reports',
    h('p', { class: 'muted' }, 'Extra context saved with each new note and included wherever it goes: trackers, Slack, your coding agent, Copy and exports. Details that are off are never collected.'),
    h('div', { class: 'card details' },
      h('div', { class: 'detail-bar' }, total, msg, reset),
      ...groups));
}

// ---- Ticket fields and Improve ----

const TRACKER_COLUMNS: Array<{ key: string; label: string; placeholder: string }> = [
  { key: 'jira', label: 'Jira priority', placeholder: 'Highest' },
  { key: 'azure-devops', label: 'Azure DevOps severity', placeholder: '1 - Critical' },
  { key: 'linear', label: 'Linear priority (1–4)', placeholder: '1' },
  { key: 'github', label: 'GitHub label', placeholder: 'severity: critical' },
  { key: 'gitlab', label: 'GitLab label', placeholder: 'severity::critical' },
  { key: 'clickup', label: 'ClickUp priority (1–4)', placeholder: '1' },
];

async function improveSection(): Promise<HTMLElement> {
  let config = normalizeImprove(await sync(IMPROVE_KEY));
  const secret = (await local<{ apiKey?: string }>(IMPROVE_SECRET_KEY)) ?? {};
  const chromeStatus = await chromeAiStatus();
  const chromeUsable = chromeStatus !== 'unsupported' && chromeStatus !== 'unavailable';

  // -- Which model --
  const now = h('div', { class: 'connection' }, h('span', { class: 'conn-state' }, 'Checking…'));
  const refreshNow = async () => {
    const m = await send<{ label: string; privacy: string } | null>({ type: 'improve-status' }).catch(() => null);
    clear(now);
    now.append(h('span', { class: 'conn-state' },
      h('i', { class: `dot ${m ? 'ok' : ''}` }),
      m ? h('span', {}, h('b', {}, m.label), ` · ${m.privacy}`) : h('span', {}, config.provider === 'none' ? 'No AI: notes get the Expected / Actual form only.' : 'No model is ready, so notes get the Expected / Actual form only.')));
  };
  const choice = h('select', { id: 'imp-provider' },
    h('option', { value: 'auto' }, __FIREFOX__ ? 'Automatic: your key, else your coding agent, else no AI' : 'Automatic: your key, else Chrome\'s built-in AI, else no AI'),
    chromeUsable ? h('option', { value: 'chrome' }, 'Chrome\'s built-in AI (on this computer)') : null,
    ...(Object.keys(PROVIDERS) as KeyProvider[]).map((k) => h('option', { value: k }, `${PROVIDERS[k].label}, with your key`)),
    h('option', { value: 'agent' }, 'Your coding agent (pair it under Connect AI)'),
    h('option', { value: 'none' }, 'No AI (the form only)'));
  choice.value = config.provider === 'chrome' && !chromeUsable ? 'auto' : config.provider;

  const chromeMsg = h('span', { class: 'small muted' });
  const download = h('button', { class: 'btn', hidden: chromeStatus !== 'downloadable' }, 'Download Chrome\'s model');
  download.addEventListener('click', () => void (async () => {
    download.disabled = true;
    try {
      await downloadChromeAi((f) => { chromeMsg.textContent = `Downloading… ${Math.round(f * 100)}%`; });
      chromeMsg.textContent = 'Ready: notes can be drafted on this computer.';
      download.hidden = true;
      void refreshNow();
    } catch (e) {
      chromeMsg.textContent = e instanceof Error ? e.message : String(e);
      download.disabled = false;
    }
  })());
  chromeMsg.textContent = {
    available: 'Ready on this computer. Free, and nothing leaves your computer.',
    downloadable: 'This computer can run it after a one-time download of the model (several GB).',
    downloading: 'Chrome is downloading the model.',
    unavailable: 'This computer doesn\'t meet Chrome\'s requirements for its built-in model (about 22 GB free disk, and a GPU with more than 4 GB of memory or 16 GB of RAM).',
    unsupported: 'This version of Chrome has no built-in model.',
  }[chromeStatus];

  const keyProvider = h('select', { id: 'imp-key-provider' }, ...(Object.keys(PROVIDERS) as KeyProvider[]).map((k) => h('option', { value: k }, PROVIDERS[k].label)));
  keyProvider.value = config.keyProvider ?? 'anthropic';
  const apiKey = h('input', { type: 'password', id: 'imp-key', autocomplete: 'off', placeholder: secret.apiKey ? '•••••••• (saved)' : 'Paste the key' });
  const model = h('input', { type: 'text', id: 'imp-model', value: config.model ?? '' });
  const ollamaUrl = h('input', { type: 'url', id: 'imp-ollama', value: config.ollamaUrl ?? '', placeholder: DEFAULT_OLLAMA });
  const keyHelp = h('span', { class: 'help' });
  const keyField = h('label', { class: 'field' }, h('span', {}, 'API key'), apiKey, h('span', { class: 'help' }, 'Kept on this computer only, like your tokens. Never synced or exported.'));
  const ollamaField = h('label', { class: 'field' }, h('span', {}, 'Ollama address'), ollamaUrl);
  const syncKeyFields = () => {
    const p = keyProvider.value as KeyProvider;
    model.placeholder = PROVIDERS[p].defaultModel;
    keyHelp.textContent = PROVIDERS[p].keyHelp;
    keyField.hidden = !PROVIDERS[p].needsKey;
    ollamaField.hidden = p !== 'ollama';
  };
  keyProvider.addEventListener('change', syncKeyFields);
  syncKeyFields();
  const keyMsg = h('div', { class: 'status', role: 'status' });
  const saveKey = h('button', { class: 'btn primary' }, 'Save');
  saveKey.addEventListener('click', () => {
    const p = keyProvider.value as KeyProvider;
    // Asked for in the click, before anything is awaited.
    const asking = requestOrigins(providerHosts(p, ollamaUrl.value.trim()));
    void (async () => {
      if (!(await asking)) { status(keyMsg, `${BROWSER} didn't allow access to ${PROVIDERS[p].label}, so Improve can't reach it.`, false); return; }
      config = normalizeImprove({ ...config, keyProvider: p, model: model.value, ollamaUrl: ollamaUrl.value, provider: choice.value });
      await chrome.storage.sync.set({ [IMPROVE_KEY]: config });
      if (apiKey.value.trim()) {
        await chrome.storage.local.set({ [IMPROVE_SECRET_KEY]: { apiKey: apiKey.value.trim() } });
        apiKey.value = '';
        apiKey.placeholder = '•••••••• (saved)';
      }
      status(keyMsg, 'Saved.', true);
      void refreshNow();
    })();
  });
  const removeKey = h('button', { class: 'btn' }, 'Remove key');
  removeKey.addEventListener('click', () => void (async () => {
    await chrome.storage.local.remove(IMPROVE_SECRET_KEY);
    apiKey.placeholder = 'Paste the key';
    status(keyMsg, 'Removed.', true);
    void refreshNow();
  })());
  choice.addEventListener('change', () => void (async () => {
    config = normalizeImprove({ ...config, provider: choice.value });
    await chrome.storage.sync.set({ [IMPROVE_KEY]: config });
    void refreshNow();
  })());

  // -- Team rules --
  const rules = config.rules;
  const sevRows = h('div', { class: 'sev-rows' });
  const sevRow = (s: SeverityRule) => {
    const name = h('input', { type: 'text', value: s.name, 'aria-label': 'Severity name', 'data-k': 'name' });
    const def = h('input', { type: 'text', value: s.definition, 'aria-label': `What ${s.name || 'this severity'} means`, placeholder: 'e.g. Blocks checkout', 'data-k': 'definition' });
    const maps = TRACKER_COLUMNS.map((c) => h('label', { class: 'field small' }, h('span', { class: 'muted' }, c.label),
      h('input', { type: 'text', value: s.trackers?.[c.key] ?? '', placeholder: c.placeholder, 'data-tracker': c.key })));
    const row = h('div', { class: 'form-group sev-row' },
      h('div', { class: 'row' }, h('span', { class: 'field', style: 'flex: 0 0 160px' }, name), h('span', { class: 'field', style: 'flex: 1' }, def),
        h('button', { class: 'btn icon', title: 'Remove', 'aria-label': `Remove ${s.name}`, onclick: () => row.remove() }, '×')),
      h('div', { class: 'sev-maps' }, ...maps));
    return row;
  };
  for (const s of rules.severities) sevRows.append(sevRow(s));
  const addSev = h('button', { class: 'btn', onclick: () => sevRows.append(sevRow({ name: '', definition: '' })) }, 'Add severity');
  const types = h('input', { type: 'text', id: 'imp-types', value: rules.types.join(', ') });
  const titleFormat = h('input', { type: 'text', id: 'imp-title', value: rules.titleFormat ?? '{summary}' });
  const language = h('input', { type: 'text', id: 'imp-lang', value: rules.language ?? '', placeholder: 'Same as the tester writes in' });
  const SECTIONS: Array<[ReportSection, string]> = [['expected', 'Expected'], ['actual', 'Actual'], ['steps', 'Steps'], ['severity', 'Severity']];
  const required = SECTIONS.map(([k, label]) => h('label', { class: 'check' }, h('input', { type: 'checkbox', value: k, checked: rules.required?.includes(k) }), h('span', {}, label)));
  const form = h('input', { type: 'checkbox', id: 'imp-form', checked: config.form });
  const every = h('input', { type: 'checkbox', id: 'imp-every', checked: rules.improveEvery });
  const rulesMsg = h('div', { class: 'status', role: 'status' });
  const saveRules = h('button', { class: 'btn primary' }, 'Save rules');
  saveRules.addEventListener('click', () => void (async () => {
    const severities: SeverityRule[] = [...sevRows.querySelectorAll<HTMLElement>('.sev-row')].map((row) => ({
      name: row.querySelector<HTMLInputElement>('[data-k="name"]')!.value,
      definition: row.querySelector<HTMLInputElement>('[data-k="definition"]')!.value,
      trackers: Object.fromEntries([...row.querySelectorAll<HTMLInputElement>('[data-tracker]')].map((i) => [i.dataset.tracker!, i.value])),
    }));
    const next = normalizeImprove({
      ...config,
      form: form.checked,
      rules: {
        severities, types: types.value.split(','), titleFormat: titleFormat.value, language: language.value,
        required: required.map((l) => l.querySelector('input')!).filter((i) => i.checked).map((i) => i.value),
        improveEvery: every.checked,
      },
    });
    if (severities.filter((s) => s.name.trim()).length === 0) { status(rulesMsg, 'Add at least one severity.', false); return; }
    try {
      await chrome.storage.sync.set({ [IMPROVE_KEY]: next });
      config = next;
      status(rulesMsg, 'Saved. Open notes pick the rules up the next time a note opens.', true);
    } catch (e) {
      status(rulesMsg, e instanceof Error ? e.message : String(e), false);
    }
  })());
  const reset = h('button', { class: 'btn', onclick: () => { clear(sevRows); for (const s of DEFAULT_RULES.severities) sevRows.append(sevRow(s)); types.value = DEFAULT_RULES.types.join(', '); } }, 'Use the default severities');

  void refreshNow();
  return section('improve', 'Ticket fields',
    h('p', { class: 'muted' }, 'Notes can carry Expected, Actual, Steps and a severity, which trackers and coding agents receive. Improve drafts them from the comment, the screenshot and the page; the tester always sees the draft and decides. Notes work the same without AI.'),
    h('div', { class: 'card stack' },
      h('h2', {}, 'Model for Improve'),
      h('p', { class: 'small muted' }, 'Setting up for the first time? ', h('a', { href: '#connect-ai' }, 'Connect AI'), ' walks you through it in three steps.'),
      now,
      h('label', { class: 'field' }, h('span', {}, 'Use'), choice),
      // Firefox has no built-in model.
      __FIREFOX__ ? null : h('div', { class: 'form-group' },
        h('strong', {}, 'Chrome\'s built-in AI'),
        h('div', { class: 'row' }, chromeMsg, h('span', { class: 'spacer' }), download)),
      h('div', { class: 'form-group' },
        h('strong', {}, 'Your own API key'),
        h('span', { class: 'small muted' }, 'Better at the clarifying question and the severity. The note, and its screenshot where the site allows screenshots, go to that provider.'),
        h('label', { class: 'field' }, h('span', {}, 'Provider'), keyProvider, keyHelp),
        keyField, ollamaField,
        h('label', { class: 'field' }, h('span', {}, 'Model'), model, h('span', { class: 'help' }, 'Leave empty for the default shown.')),
        h('div', { class: 'row' }, saveKey, removeKey, keyMsg))),
    h('div', { class: 'card stack' },
      h('h2', {}, 'Team rules'),
      h('p', { class: 'muted small' }, 'Part of team presets: export them under Team presets and everyone drafts and files tickets the same way.'),
      h('label', { class: 'check' }, form, h('span', {}, 'Show the Expected / Actual fields on notes')),
      h('label', { class: 'check' }, every, h('span', {}, 'Improve every new note (when a model is ready). The tester still confirms each draft.')),
      h('h3', {}, 'Severities, most severe first'),
      h('p', { class: 'muted small' }, 'In your team\'s words: the model reads these to pick one. Each maps to a value in every tracker a note can go to.'),
      sevRows,
      h('div', { class: 'row' }, addSev, reset),
      h('label', { class: 'field' }, h('span', {}, 'Types'), types, h('span', { class: 'help' }, 'Comma separated, e.g. Visual, Functional, Content.')),
      h('label', { class: 'field' }, h('span', {}, 'Title format'), titleFormat,
        h('span', { class: 'help' }, 'For drafted titles. {summary}, {component}, {page}, {severity} and {type} are filled in, e.g. "[{severity}] {component}: {summary}".')),
      h('div', { class: 'field' }, h('span', {}, 'Required before a note can be saved'), h('div', { class: 'row' }, ...required)),
      h('label', { class: 'field' }, h('span', {}, 'Ticket language'), language,
        h('span', { class: 'help' }, 'e.g. English. Drafts come out in this language, with the tester\'s own words underneath.')),
      h('div', { class: 'row' }, saveRules, rulesMsg)));
}

// ---- Connect AI: the short way for testers and PMs ----

/** Where each provider hands out keys, for the "Get a key" link. */
const KEY_PAGES: Record<'anthropic' | 'openai' | 'gemini', { name: string; url: string }> = {
  anthropic: { name: 'Claude (Anthropic)', url: 'https://console.anthropic.com/settings/keys' },
  openai: { name: 'ChatGPT (OpenAI)', url: 'https://platform.openai.com/api-keys' },
  gemini: { name: 'Gemini (Google)', url: 'https://aistudio.google.com/app/apikey' },
};

/** A command to run in a terminal, with a Copy button. */
function cmd(text: string): HTMLElement {
  const copy = h('button', { type: 'button', class: 'btn sm ghost', 'aria-label': `Copy: ${text}` }, 'Copy');
  copy.addEventListener('click', () => void navigator.clipboard.writeText(text).then(
    () => { copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy'; }, 1500); },
    () => { copy.textContent = 'Select and copy it'; },
  ));
  return h('div', { class: 'cmd' }, h('code', { class: 'block' }, text), copy);
}

async function connectAiSection(): Promise<HTMLElement> {
  const chromeStatus = await chromeAiStatus();
  const radioName = 'connect-ai-provider';
  const now = h('div', { class: 'connection' });
  const refreshNow = async () => {
    const m = await send<{ label: string; privacy: string } | null>({ type: 'improve-status' }).catch(() => null);
    const config = normalizeImprove(await sync(IMPROVE_KEY));
    clear(now);
    now.append(h('span', { class: 'conn-state' }, h('i', { class: `dot ${m ? 'ok' : ''}` }),
      m ? h('span', {}, h('b', {}, `Connected: ${m.label}`), ` · ${m.privacy}`)
        : h('span', {}, config.provider === 'none' ? 'Your team turned AI off under Ticket fields.' : 'Not connected yet.')));
  };

  const config = normalizeImprove(await sync(IMPROVE_KEY));
  type Pick = 'agent' | 'anthropic' | 'openai' | 'gemini' | 'chrome';
  const picks: Array<{ value: Pick; name: string; help: string }> = [
    { value: 'agent', name: 'Your coding agent', help: 'Claude Code, Codex, Gemini CLI, Cursor or Copilot. No API key: it drafts with your own plan.' },
    { value: 'anthropic', name: KEY_PAGES.anthropic.name, help: 'Best at the clarifying question and the severity.' },
    { value: 'openai', name: KEY_PAGES.openai.name, help: '' },
    { value: 'gemini', name: KEY_PAGES.gemini.name, help: 'Has a free tier.' },
    ...(chromeStatus === 'available' || chromeStatus === 'downloadable' || chromeStatus === 'downloading'
      ? [{ value: 'chrome' as const, name: 'Chrome\'s built-in AI', help: chromeStatus === 'available' ? 'Free, no key, and nothing leaves this computer.' : 'Free and no key, after a one-time download of the model (several GB).' }]
      : []),
  ];
  const initial: Pick = config.provider === 'agent' ? 'agent' : config.provider === 'chrome' ? 'chrome' : config.keyProvider && config.keyProvider !== 'ollama' ? config.keyProvider : 'anthropic';
  const radios = picks.map((p) => h('input', { type: 'radio', name: radioName, value: p.value, checked: p.value === initial, 'data-ai': p.value }));
  const choices = picks.map((p, i) => h('div', { class: 'conn' },
    h('div', { class: 'conn-head' }, h('label', { class: 'check' }, radios[i]!, h('span', {}, h('b', {}, p.name), p.help ? h('span', { class: 'small muted' }, ` · ${p.help}`) : null)))));
  const picked = (): Pick => (radios.find((r) => r.checked)?.value ?? 'anthropic') as Pick;

  const getKey = h('a', { class: 'btn', target: '_blank', rel: 'noopener noreferrer', 'data-action': 'get-key' }, 'Get a key');
  const getKeyHelp = h('span', { class: 'small muted' });
  const apiKey = h('input', { type: 'password', id: 'connect-ai-key', autocomplete: 'off', placeholder: 'Paste the key here', 'aria-label': 'API key' });
  const keySteps = h('div', { class: 'stack' },
    h('h3', {}, '2. Get a key'),
    h('div', { class: 'row' }, getKey, getKeyHelp),
    h('h3', {}, '3. Paste it'),
    h('label', { class: 'field' }, apiKey, h('span', { class: 'help' }, 'Kept on this computer only. Never synced, exported or put in team presets.')));
  const chromeSteps = h('div', { class: 'stack' },
    h('h3', {}, '2. Nothing else to do'),
    h('p', { class: 'small muted' }, chromeStatus === 'available' ? 'Chrome\'s model is ready on this computer.' : 'Connect downloads Chrome\'s model once. Keep this page open until it finishes.'));
  // -- The coding agent: start it, then pair Improve with its bridge --
  type AgentStatus = { paired: boolean; project?: string; agent?: string; connected: boolean; current: boolean };
  const agentState = async () => send<AgentStatus>({ type: 'improve-agent', action: 'status' }).catch((): AgentStatus => ({ paired: false, connected: false, current: false }));
  const pairBox = h('div', { class: 'stack', 'data-connect': 'pair' });
  const pairMsg = h('div', { class: 'status', role: 'status' });
  const renderPair = async () => {
    const st = await agentState();
    if (st.paired) {
      const running = st.connected ? `${st.agent && st.agent !== 'Coding agent' ? st.agent : 'An agent'} is running there.` : 'No agent is running there right now.';
      pairBox.replaceChildren(h('div', { class: 'row' },
        h('span', { class: `status ${st.connected ? 'ok' : ''}` }, `Paired with ${st.project || 'a project'}. ${running}`),
        h('button', { type: 'button', class: 'btn sm ghost', onclick: () => void send({ type: 'improve-agent', action: 'unpair' }).then(renderPair) }, 'Unpair')));
      return;
    }
    const code = h('input', { type: 'text', id: 'connect-ai-code', placeholder: '47213-583914', 'aria-label': 'Pairing code', inputmode: 'numeric' });
    const pair = () => {
      const ask = requestOrigins(['http://127.0.0.1/*']);
      void ask.then(async (granted) => {
        if (!granted) { status(pairMsg, `${BROWSER} needs access to 127.0.0.1 to reach the agent.`, false); return; }
        const r = await send<{ ok: boolean; project?: string; message?: string }>({ type: 'improve-agent', action: 'pair', code: code.value });
        if (!r.ok) { status(pairMsg, r.message ?? 'Pairing failed.', false); return; }
        status(pairMsg, `Paired with ${r.project || 'your project'}.`, true);
        void renderPair();
      });
    };
    code.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); pair(); } });
    pairBox.replaceChildren(
      h('span', { class: 'help' }, 'Get a code: in Claude Code run ', h('code', {}, '/agentic-ui:pair'), '; with another agent ask it to "pair the extension", or run ', h('code', {}, PAIR_COMMAND), '.'),
      h('div', { class: 'row' }, h('div', { style: 'flex:1' }, code), h('button', { type: 'button', class: 'btn', 'data-action': 'pair-agent', onclick: pair }, 'Pair')));
  };
  const step = (...c: Array<Node | string>) => h('li', {}, ...c);
  const agentSteps = h('div', { class: 'stack' },
    h('h3', {}, '2. Install and start your agent'),
    h('p', { class: 'small muted' }, 'You need Node.js 20 or later (nodejs.org) and the agent itself. Commands go in a terminal: Terminal on macOS, PowerShell on Windows.'),
    h('details', { class: 'conn agent-setup', open: true, 'data-setup': 'claude-code' },
      h('summary', {}, h('b', {}, 'Claude Code')),
      h('ol', { class: 'steps' },
        step('Install Claude Code if you don\'t have it, and sign in with your Claude account: see ',
          h('a', { href: 'https://docs.claude.com/en/docs/claude-code/setup', target: '_blank', rel: 'noopener noreferrer' }, 'Claude Code setup'), '.'),
        step('Install the agentic-ui plugin. You do this once per computer:',
          cmd(`claude plugin marketplace add https://github.com/${PLUGIN_REPO}.git`),
          cmd('claude plugin install agentic-ui@agentic-ui'),
          h('span', { class: 'help' }, 'Or inside Claude Code: ', h('code', {}, `/plugin marketplace add ${PLUGIN_REPO}`), ', then ', h('code', {}, '/plugin install agentic-ui@agentic-ui'), '.')),
        step('Start Claude Code with the agentic-ui channel on, so ticket requests reach it on their own. Any folder works; a new empty one is fine:',
          cmd('claude --dangerously-load-development-channels plugin:agentic-ui@agentic-ui')),
        step('Leave it running while you test. To update the plugin later, run ', h('code', {}, '/plugin'), ' in Claude Code, update agentic-ui, and start it again.'))),
    h('details', { class: 'conn agent-setup', 'data-setup': 'other' },
      h('summary', {}, h('b', {}, SETUP_AGENTS.map((a) => a.label.replace(/ \(.*\)$/, '')).join(', '))),
      h('ol', { class: 'steps' },
        step('Set the agent up once per computer. For Codex:', cmd(`${SETUP_COMMAND} codex`),
          h('span', { class: 'help' }, `For the others, end it with ${SETUP_AGENTS.filter((a) => a.arg !== 'codex').map((a) => a.arg).join(', ')} instead. Cursor and Copilot are set up per folder: run it in the folder you open in them.`)),
        step('Restart the agent so it loads the agentic-ui tools.'),
        step('Ask it to "watch for ticket requests", and leave it watching. These agents can\'t be sent requests on their own, so they only see one while they watch.'))),
    h('h3', {}, '3. Pair'),
    pairBox, pairMsg);
  void renderPair();

  const sync2 = () => {
    const p = picked();
    keySteps.hidden = p === 'chrome' || p === 'agent';
    chromeSteps.hidden = p !== 'chrome';
    agentSteps.hidden = p !== 'agent';
    if (p !== 'chrome' && p !== 'agent') {
      getKey.setAttribute('href', KEY_PAGES[p].url);
      getKeyHelp.textContent = `Opens ${new URL(KEY_PAGES[p].url).host}. Create a key, copy it, and come back. Keys are billed by the provider, separately from a ${p === 'anthropic' ? 'Claude' : p === 'openai' ? 'ChatGPT' : 'Gemini'} subscription.`;
    }
  };
  for (const r of radios) r.addEventListener('change', sync2);
  sync2();

  const msg = h('div', { class: 'status', role: 'status', 'data-connect': 'status' });
  const connect = h('button', { class: 'btn primary', 'data-action': 'connect-ai' }, 'Connect');
  connect.addEventListener('click', () => {
    const p = picked();
    // Asked for in the click, before anything is awaited.
    const asking = p === 'chrome' || p === 'agent' ? Promise.resolve(true) : requestOrigins(providerHosts(p));
    const key = apiKey.value.trim();
    void (async () => {
      connect.disabled = true;
      try {
        const current = normalizeImprove(await sync(IMPROVE_KEY));
        if (p === 'agent') {
          const st = await agentState();
          if (!st.paired) { status(msg, 'Pair your agent first (step 3).', false); return; }
          await chrome.storage.sync.set({ [IMPROVE_KEY]: normalizeImprove({ ...current, provider: 'agent' }) });
          await refreshNow();
          const who = st.agent && st.agent !== 'Coding agent' ? st.agent : 'your agent';
          status(msg, !st.current && st.connected
            ? `Connected, but the agentic-ui bridge${st.project ? ` in ${st.project}` : ''} is too old to draft tickets: update the plugin and restart ${who}.`
            : st.connected ? `Connected to ${who}. Go back to your note: Improve runs as soon as you're there.`
              : `Connected. Start ${who}${st.project ? ` in ${st.project}` : ''} before you click Improve.`, st.current || !st.connected);
          return;
        }
        if (p === 'chrome') {
          if (chromeStatus !== 'available') {
            await downloadChromeAi((f) => { msg.textContent = `Downloading Chrome's model… ${Math.round(f * 100)}%`; });
          }
          await chrome.storage.sync.set({ [IMPROVE_KEY]: normalizeImprove({ ...current, provider: 'chrome' }) });
        } else {
          if (!(await asking)) { status(msg, `${BROWSER} didn't allow access to ${KEY_PAGES[p].name}, so Improve can't reach it. Click Connect again and choose Allow.`, false); return; }
          const saved = (await local<{ apiKey?: string }>(IMPROVE_SECRET_KEY))?.apiKey;
          if (!key && !(saved && current.keyProvider === p)) { status(msg, 'Paste the key first.', false); apiKey.focus(); return; }
          status(msg, 'Checking the key…', true);
          const test = await send<{ ok: boolean; message: string }>({ type: 'improve-test', provider: p, ...(key ? { apiKey: key } : {}) });
          if (!test.ok) { status(msg, test.message, false); return; }
          // A different provider's model name wouldn't work here: back to its default.
          const model = current.keyProvider === p ? current.model : undefined;
          await chrome.storage.sync.set({ [IMPROVE_KEY]: normalizeImprove({ ...current, provider: p, keyProvider: p, model }) });
          if (key) await chrome.storage.local.set({ [IMPROVE_SECRET_KEY]: { apiKey: key } });
          apiKey.value = '';
          apiKey.placeholder = '•••••••• (saved)';
        }
        await refreshNow();
        status(msg, 'Connected. Go back to your note: Improve runs as soon as you\'re there.', true);
      } catch (e) {
        status(msg, e instanceof Error ? e.message : String(e), false);
      } finally {
        connect.disabled = false;
      }
    })();
  });

  void refreshNow();
  return section('connect-ai', 'Connect AI',
    h('p', { class: 'muted' }, 'Improve turns a quick note into a clear ticket: a title, Expected and Actual, steps and a severity. You check every draft before it\'s sent, and you can improve tickets you already sent too.'),
    h('div', { class: 'card stack' },
      now,
      h('h3', {}, '1. Choose an AI'),
      h('div', { class: 'conns', role: 'radiogroup', 'aria-label': 'AI provider' }, ...choices),
      keySteps, chromeSteps, agentSteps,
      h('div', { class: 'row' }, connect, msg)),
    h('p', { class: 'small muted' }, 'The note, and its screenshot where the site allows screenshots, go to the AI you choose. A team lead can set the AI and the team\'s severities once and share them under Team presets; then each person only pastes their own key. Ollama, model names and the team rules are under Ticket fields.'));
}

// ---- Team presets ----

interface Preset { agenticUiPreset: 1; sites: Record<string, SiteSettings>; handlers: Record<string, Record<string, unknown>>; links?: unknown; toolbar?: unknown; details?: unknown; improve?: unknown }

function presetsSection(): HTMLElement {
  const out = h('div', { class: 'status', role: 'status' });
  const exportBtn = h('button', {
    class: 'btn', onclick: async () => {
      const all = (await chrome.storage.sync.get(null)) as Record<string, unknown>;
      const preset: Preset = { agenticUiPreset: 1, sites: {}, handlers: {} };
      for (const [k, v] of Object.entries(all)) {
        if (k.startsWith('site:')) preset.sites[k.slice(5)] = migrateSite(v as SiteSettings);
        if (k.startsWith('handler:')) {
          const schema = connector(k.slice(8))?.settings?.schema;
          // Synced settings never hold secrets, but strip them again in case.
          preset.handlers[k.slice(8)] = schema ? splitSecrets(schema, v as Record<string, unknown>).plain : (v as Record<string, unknown>);
        }
      }
      if (storedGroups(all[LINKS_KEY]).length) preset.links = storedGroups(all[LINKS_KEY]);
      if (all[TOOLBAR_SETTINGS_KEY]) preset.toolbar = all[TOOLBAR_SETTINGS_KEY];
      if (all[DETAILS_KEY]) preset.details = all[DETAILS_KEY];
      // Team rules and the model choice; the API key is in local storage and never exported.
      if (all[IMPROVE_KEY]) preset.improve = all[IMPROVE_KEY];
      const url = URL.createObjectURL(new Blob([JSON.stringify(preset, null, 2)], { type: 'application/json' }));
      h('a', { href: url, download: 'agentic-ui-preset.json' }).click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status(out, 'Exported. The file has no tokens; each person adds their own.', true);
    },
  }, 'Export settings');
  const file = h('input', { type: 'file', accept: 'application/json,.json', 'aria-label': 'Preset file' });
  file.addEventListener('change', () => void (async () => {
    const f = file.files?.[0];
    if (!f) return;
    try {
      const p = JSON.parse(await f.text()) as Preset;
      if (p.agenticUiPreset !== 1) throw new Error('This is not an Agentic UI preset file.');
      const set: Record<string, unknown> = {};
      for (const [origin, s] of Object.entries(p.sites ?? {})) if (originOf(origin)) set[siteKey(origin)] = migrateSite(s);
      for (const [name, c] of Object.entries(p.handlers ?? {})) {
        const schema = connector(name)?.settings?.schema;
        if (!schema) continue;
        const current = (await sync<Record<string, unknown>>(handlerKey(name))) ?? {};
        set[handlerKey(name)] = { ...current, ...splitSecrets(schema, c).plain };
      }
      if (p.links) set[LINKS_KEY] = storedGroups(p.links);
      if (p.toolbar) set[TOOLBAR_SETTINGS_KEY] = p.toolbar;
      if (p.details && typeof p.details === 'object') set[DETAILS_KEY] = p.details;
      if (p.improve && typeof p.improve === 'object') set[IMPROVE_KEY] = normalizeImprove(p.improve);
      await chrome.storage.sync.set(set);
      await send({ type: 'sync-content-scripts' });
      status(out, `Imported ${Object.keys(p.sites ?? {}).length} sites. Add your own tokens below.`, true);
      setTimeout(() => location.reload(), 900);
    } catch (e) {
      status(out, e instanceof Error ? e.message : String(e), false);
    }
  })());
  return section('presets', 'Team presets',
    h('div', { class: 'card stack' },
      h('p', { class: 'muted' }, 'A team lead sets up the sites, destinations and ticket rules once and exports them. Others import the file and add only their own tokens and keys.'),
      h('div', { class: 'row' }, exportBtn, h('label', { class: 'btn' }, 'Import settings…', h('span', { style: 'display:none' }, file))),
      out));
}

function generalSection(): HTMLElement {
  if (__FIREFOX__) {
    return section('general', 'Shortcuts',
      h('div', { class: 'card' },
        h('p', {}, 'Alt+Shift+A opens the toolbar and lets the page be captured, like clicking the icon. Alt+Shift+N opens the notes sidebar on the page\'s notes: Firefox opens it only from a shortcut or a menu, so the toolbar\'s Notes button shows its own list. Change either on Firefox\'s shortcuts page.'),
        h('button', { class: 'btn', onclick: () => void (chrome.commands as unknown as { openShortcutSettings(): Promise<void> }).openShortcutSettings() }, 'Open Firefox shortcuts')));
  }
  return section('general', 'Shortcut',
    h('div', { class: 'card' },
      h('p', {}, 'The extension shortcut (Alt+Shift+A by default) opens the toolbar and lets the page be captured, like clicking the icon. Change it on Chrome\'s shortcuts page.'),
      h('button', { class: 'btn', onclick: () => void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }) }, 'Open Chrome shortcuts')));
}


// ---- Get started: what the extension does, and the tours ----

function welcomeSection(): HTMLElement {
  const go = (id: string) => (e: Event) => { e.preventDefault(); reveal(id); };
  const goBtn = (id: string, label: string, primary = false) => h('a', { class: `btn sm${primary ? ' primary' : ''}`, href: `#${id}`, onclick: go(id) }, label);
  const feature = (n: number, title: string, body: string, tips: string[], ...actions: HTMLElement[]) =>
    h('div', { class: 'card feature', 'data-feature': String(n) },
      h('h2', {}, h('span', { class: 'n' }, n), title),
      h('p', {}, body),
      tips.length ? h('ul', {}, ...tips.map((t) => h('li', {}, t))) : null,
      actions.length ? h('div', { class: 'row' }, ...actions) : null);
  const out = h('span', { class: 'status', role: 'status' });
  return section('welcome', 'Get started',
    h('div', { class: 'welcome-hero' },
      h('p', {}, 'Point at anything on a web page, say what should change, and send it, with the element, its source file, a screenshot and the page details, to your coding agent or your team\'s tracker.')),
    h('div', { class: 'feature-grid' },
      feature(1, 'Leave notes on any page',
        'Click the extension icon (or press Alt+Shift+A) to open the toolbar, turn on Annotate and click an element.',
        ['Shift-click several elements, drag an area, or Alt-drag text', 'Select text without annotating and press Comment', 'Notes are numbered pins on the page; drafts wait until you send them']),
      feature(2, 'Send them where the work happens',
        'Each site has a destination: a coding agent on your computer, a tracker, or a file.',
        ['Coding agents: Claude Code, Codex, Gemini, Cursor, Copilot and more, paired with one command', 'Trackers: Jira, Azure DevOps, Linear, GitHub, GitLab, Slack', 'Export: PDF, spreadsheet, web page, Markdown or JSON'],
        goBtn('sites', 'Set up a site', true)),
      feature(3, 'Record a flow',
        __FIREFOX__
          ? 'Press Flow on the toolbar and click through a bug. You get a replay of the page, numbered steps, and the errors, warnings and failed requests along the way, as one ticket.'
          : 'Press Flow on the toolbar and click through a bug. You get a video, numbered steps, and the errors, warnings and failed requests along the way, as one ticket.',
        [__FIREFOX__ ? 'Firefox can\'t record video: the replay is the page itself, for anyone or the agent to step through' : 'Video + replay also keeps the page itself, for the agent to inspect', `Missed it? The ${PANEL}'s Replay tab keeps the last 3 minutes`]),
      feature(4, 'Clear tickets with AI',
        'Improve turns a quick note into a ticket: a title, Expected and Actual, steps and a severity from your team\'s rules. You check every draft.',
        [__FIREFOX__ ? 'Use an API key, Ollama, or your paired coding agent' : 'Use an API key, Chrome\'s built-in model, Ollama, or your paired coding agent'],
        goBtn('connect-ai', 'Connect AI'), goBtn('improve', 'Ticket fields')),
      feature(5, 'Work with your team',
        `The ${PANEL}'s Team tab shows teammates' open notes from your tracker, with pins on their pages. Pick one to work on, or send it to your agent.`,
        ['Link localhost to staging so tickets show on the same pages', 'Share your setup as a team preset; tokens stay private'],
        goBtn('links', 'Linked sites'), goBtn('presets', 'Team presets')),
      feature(6, 'Check the fixes',
        'When a fix is deployed, mark it, and the reporter sees it waiting. They say Fixed, or Not fixed with what\'s still wrong and a new screenshot.',
        ['The note\'s ⋯ menu changes the ticket\'s status and its screenshots'])),
    h('div', { class: 'card stack' },
      h('h2', {}, 'Guided tours'),
      h('p', { class: 'muted' }, `Short walk-throughs of each part: the toolbar on a page, a note's card, the ${PANEL}, and these settings. Each shows once on its own; start them again here.`),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', type: 'button', 'data-action': 'settings-tour', onclick: () => tourSettings() }, 'Tour the settings'),
        h('button', {
          class: 'btn', type: 'button', 'data-action': 'reset-tours',
          onclick: () => void resetTours().then(() => status(out, 'Done. Each tour shows again the next time you open its part of the extension.', true)),
        }, 'Show all tours again'),
        out),
      h('p', { class: 'small muted' }, `The ? button in the corner of the ${PANEL} and of these settings starts their tour; the toolbar's tour is under its settings button.`)));
}

function tourSettings(): void {
  // It opens each section in turn; afterwards, back to the one the user was on.
  const from = location.hash.slice(1);
  runPageTour('settings', settingsTourSteps(reveal), { label: 'Settings tour', onEnd: () => reveal(from) });
}

async function main(): Promise<void> {
  page.append(
    await sitesSection(),
    await linksSection(),
    ...(await Promise.all(SETUP_PAGES.map(destinationSection))),
    await detailsSection(),
    await improveSection(),
    await connectAiSection(),
    presetsSection(),
    generalSection(),
    welcomeSection(),
  );
  reveal(location.hash.slice(1));
  window.addEventListener('hashchange', () => reveal(location.hash.slice(1)));
  tourButton(tourSettings);
  // Sent on from the side panel's tour: start now. Otherwise the first time, unless Get started is open: it offers the tour itself.
  const params = new URLSearchParams(location.search);
  if (params.get('tour')) {
    params.delete('tour');
    history.replaceState(null, '', `${params.size ? `?${params}` : location.pathname}${location.hash}`);
    setTimeout(tourSettings, 300);
  } else if (location.hash.slice(1) !== 'welcome') void offerPageTour('settings', tourSettings);
}

void main();

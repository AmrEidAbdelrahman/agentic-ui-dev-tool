// Onboarding: which guided tours the user has been through, and the side panel's and settings
// page's tours. The toolbar's own tours (the bar, a note's card) live in @agentic-ui/toolbar and
// are remembered here too, through `tourHost`.

import { startTour, type TourHost, type TourId, type TourStep } from '@agentic-ui/toolbar';
import { send } from './shared.js';

declare const __TEST__: boolean;
declare const __FIREFOX__: boolean;

/** chrome.storage.local: the ids of the tours already seen (or skipped). */
export const TOURS_KEY = 'agentic-ui:tours';

export type ExtensionTour = TourId | 'panel' | 'settings';
export const ALL_TOURS: ExtensionTour[] = ['toolbar', 'note', 'saved-note', 'panel', 'settings'];

export async function toursSeen(): Promise<Set<string>> {
  const v = (await chrome.storage.local.get(TOURS_KEY))[TOURS_KEY];
  if (Array.isArray(v)) return new Set(v.map(String));
  // Tests start with every tour seen, so tours don't cover what they click; a test of a tour stores [].
  return new Set(__TEST__ ? ALL_TOURS : []);
}

export async function markTourSeen(id: ExtensionTour): Promise<void> {
  const seen = await toursSeen();
  if (seen.has(id)) return;
  seen.add(id);
  await chrome.storage.local.set({ [TOURS_KEY]: [...seen] });
}

/** Every tour starts again on its own, the next time its part of the extension shows. */
export async function resetTours(): Promise<void> {
  await chrome.storage.local.set({ [TOURS_KEY]: [] });
}

/** For the toolbar's `tours` option. */
export const tourHost: TourHost = {
  seen: async (id) => (await toursSeen()).has(id),
  done: (id) => void markTourSeen(id).catch(() => {}),
  // The bar's tour goes on to the side panel's (Firefox can't open its sidebar from the page).
  next: (id) => (id === 'toolbar' && !__FIREFOX__ ? { label: 'Next: side panel', run: () => void send({ type: 'open-sidepanel', tab: 'notes', tour: true }).catch(() => {}) } : undefined),
};

/** Starts one of the extension pages' tours, and remembers it was seen however it ends. */
export function runPageTour(id: 'panel' | 'settings', steps: TourStep[], opts: { label: string; doneLabel?: string; next?: { label: string; run(): void }; onEnd?(finished: boolean): void }): void {
  startTour({
    container: document.body, label: opts.label, steps, ...(opts.doneLabel ? { doneLabel: opts.doneLabel } : {}), ...(opts.next ? { next: opts.next } : {}),
    onEnd: (finished) => { void markTourSeen(id).catch(() => {}); opts.onEnd?.(finished); },
  });
}

/** Starts the page's tour the first time, once it has drawn. */
export async function offerPageTour(id: 'panel' | 'settings', start: () => void): Promise<void> {
  if ((await toursSeen()).has(id)) return;
  setTimeout(start, 500);
}

/** The help icon, built as elements (Firefox's add-on review flags markup set through innerHTML). */
function helpIcon(): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag: string, attrs: Record<string, string>) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    return e;
  };
  const svg = el('svg', { width: '18', height: '18', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }) as SVGSVGElement;
  svg.append(el('circle', { cx: '12', cy: '12', r: '9' }), el('path', { d: 'M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6' }), el('path', { d: 'M12 17h.01' }));
  return svg;
}

const FAB_CSS = /* css */ `
.tour-fab {
  position: fixed; right: 16px; bottom: 16px; z-index: 50; width: 40px; height: 40px; padding: 0; display: grid; place-items: center;
  border: 0; border-radius: 50%; background: var(--accent); color: var(--accent-fg, #fff); cursor: pointer;
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.15), 0 8px 24px -6px rgba(0, 0, 0, 0.35); transition: background 0.15s, scale 0.15s;
}
.tour-fab:hover { background: var(--accent-hi); scale: 1.06; }
.tour-fab:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
@media (prefers-reduced-motion: reduce) { .tour-fab { transition: none; } .tour-fab:hover { scale: none; } }
`;

/** A round button fixed in the bottom-right corner that starts the page's tour. */
export function tourButton(start: () => void): HTMLButtonElement {
  if (!document.getElementById('agentic-ui-fab-css')) {
    const style = document.createElement('style');
    style.id = 'agentic-ui-fab-css';
    style.textContent = FAB_CSS;
    document.head.append(style);
  }
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'tour-fab';
  b.dataset.action = 'tour-fab';
  b.title = 'Take the tour';
  b.setAttribute('aria-label', 'Take the tour');
  b.append(helpIcon());
  b.onclick = start;
  document.body.append(b);
  return b;
}

const q = (sel: string) => () => document.querySelector(sel);

/** Resolves once `sel` is on the page (or after a while, so a step never hangs). */
export function waitFor(sel: string, ms = 1500): Promise<void> {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const check = () => (document.querySelector(sel) || Date.now() - t0 > ms ? resolve() : setTimeout(check, 50));
    check();
  });
}

const FAB: TourStep = {
  target: q('[data-action="tour-fab"]'), title: 'This tour, any time',
  body: 'The ? button in the corner starts it again.',
};

/** The side panel: each tab in turn, opened, and what's in it. `show` switches tabs as clicking them would. */
export function panelTourSteps(agent: string, show: (tab: 'notes' | 'team' | 'replay' | 'claude') => Promise<void>): TourStep[] {
  const tab = (t: 'notes' | 'team' | 'replay' | 'claude') => () => show(t);
  return [
    {
      enter: tab('notes'),
      title: 'All your notes, in one place',
      body: __FIREFOX__ ? 'The notes sidebar stays open as you move from page to page (Alt+Shift+N opens it). We\'ll open each of its tabs.' : 'The side panel stays open as you move from page to page. We\'ll open each of its tabs.',
    },
    {
      enter: tab('notes'), target: q('#tab-notes'), title: 'Notes',
      body: 'Every note you\'ve left, from every site, numbered like its pin on the page.',
    },
    {
      enter: tab('notes'), target: q('#panel .list'), optional: true, title: 'Each note',
      body: 'Click a note to see everything it carries below the list: its screenshot, the element and its source file, and the page details. "Show on page" takes you back to it.',
    },
    {
      enter: tab('notes'), target: q('#panel .send'), optional: true, title: 'Send from here',
      body: 'Each site\'s drafts go to its destination from these buttons, without going back to the page. Its activity (added, sent, replied to) folds out underneath.',
    },
    {
      enter: tab('notes'), target: q('#site-filter'), optional: true, title: 'One site at a time',
      body: 'With notes on more than one site, pick the one to show.',
    },
    {
      enter: tab('notes'), target: q('[data-action="export-site"]'), optional: true, title: 'Export',
      body: 'Save a site\'s notes as a PDF, a spreadsheet, a web page, Markdown or JSON, to share with people who don\'t use the extension.',
    },
    {
      enter: tab('notes'), target: q('#panel .empty'), optional: true, title: 'No notes yet',
      body: 'Once you leave notes on a page, they show up here with their send buttons, screenshots and details.',
    },
    {
      enter: tab('team'), target: q('#panel'), title: 'Team',
      body: 'Your teammates\' open notes from Jira, Azure DevOps, Linear, GitHub or GitLab, for the sites you set up. Waiting for you to check comes first, then your own, then the rest.',
      tips: ['Pick a free note to work on it, or Release it', 'Open it on its page, or send it to your coding agent', 'Mark fixes deployed, so their reporters can check them'],
    },
    {
      enter: tab('replay'), target: q('#panel'), title: 'Replay',
      body: 'Something just broke and you weren\'t recording? While the toolbar is on a page, the last 3 minutes are kept (if the site has it turned on). Pick the moments here and send them like a flow.',
    },
    {
      enter: tab('claude'), target: q('#panel'), title: agent,
      body: 'Your paired coding agent at work: its sessions live, what it\'s fixing, and its questions and permission requests, which you answer here. You can message it too.',
      tips: ['Pair a project in settings: Claude Code, Codex, Gemini, Cursor, Copilot and more'],
    },
    { ...FAB, enter: tab('notes') },
    {
      target: q('[data-action="settings"]'), title: 'Settings',
      body: 'Sites, where their notes go, ticket fields and AI. The settings have their own tour: carry on there.',
    },
  ];
}

/** The settings page: each section opened in turn, with what's in it. `go` opens a section as its link would. */
export function settingsTourSteps(go: (id: string) => void): TourStep[] {
  const open = (id: string, ready = `#${id.split('/')[0]}:not([hidden])`) => async () => { go(id); await waitFor(ready); };
  /** A tab of the new-site page, opening that page first when it isn't showing. */
  const siteTab = (t: string) => async () => {
    if (!document.querySelector(`#site-tab-${t}`)?.checkVisibility?.()) { go('sites/new'); await waitFor(`#site-tab-${t}`); }
    document.querySelector<HTMLElement>(`#site-tab-${t}`)?.click();
  };
  const handler = () => document.querySelector<HTMLAnchorElement>('.side a[href^="#handler-"]')?.getAttribute('href')?.slice(1);
  return [
    {
      enter: open('sites'),
      title: 'Settings, page by page',
      body: 'Most of this is optional: a site with a destination is enough to start. We\'ll open each page and show what\'s on it.',
    },
    {
      enter: open('sites'), target: q('#sites .site-list'), title: 'Sites',
      body: 'Every site you annotate, with where its notes go. Click a site to open its page.',
    },
    {
      enter: open('sites'), target: q('#sites .sec-top .btn.primary'), title: 'Add a site',
      body: 'Your staging site, a review app, or http://localhost:5173. Every page on it shares its settings.',
    },
    {
      enter: siteTab('site'), target: () => document.querySelector('#site-tab-site')?.parentElement, title: 'A site\'s page',
      body: 'This is what adding a site (or opening one) shows: a tab for each part of its settings. Nothing is saved until you press Save.',
    },
    {
      enter: siteTab('site'), target: q('#site-panel-site'), title: 'Site',
      body: 'Its address, and an environment label (dev, staging, prod) shown on the toolbar and sent with each note.',
    },
    {
      enter: siteTab('destination'), target: q('#site-panel-destination'), title: 'Where notes go',
      body: 'The one place this site\'s notes are sent: Jira, Azure DevOps, Linear, GitHub, GitLab, Slack, or a file. A site can use its own connection instead of the default.',
    },
    {
      enter: siteTab('agent'), target: q('#site-panel-agent'), title: 'Coding agent',
      body: 'For developers: notes can also go to the coding agent working on this project. Pair it with one command and a code.',
    },
    {
      enter: siteTab('linked'), target: q('#site-panel-linked'), title: 'Linked sites',
      body: 'Which other copies of this app share its notes, such as localhost and staging.',
    },
    {
      enter: siteTab('capture'), target: q('#site-panel-capture'), title: 'Capture',
      body: 'What the extension takes from the page: screenshots (off for real customer data), pins without a click, what Flow records, and keeping the last 3 minutes for Replay.',
    },
    {
      enter: siteTab('build'), target: q('#site-panel-build'), title: 'Build version',
      body: 'Where the page shows its commit or version, so each ticket says which build it was found on.',
    },
    {
      enter: siteTab('app'), target: q('#site-panel-app'), title: 'From your app',
      body: 'URL parameters worth keeping, and values read from the page (a user\'s role, an experiment) that notes carry.',
    },
    {
      enter: open('links'), target: q('#links .sec-content'), title: 'Linked sites',
      body: 'Group copies of the same app, such as localhost and staging. Notes and teammates\' tickets made on one show on the same pages of the others, with their own pin colour.',
    },
    {
      enter: async () => { const id = handler(); if (id) { go(id); await waitFor(`#${id}:not([hidden])`); } },
      target: () => { const id = handler(); return id ? document.querySelector(`#${id} .sec-content`) : null; }, optional: true, title: 'Destinations',
      body: 'One page per destination. Connect each tracker once with its token, or pair your coding agent with a code; then any site can send to it. Tokens stay on this computer.',
    },
    {
      enter: open('details'), target: q('#details .sec-content'), title: 'Details in tickets',
      body: 'What each note carries: the browser and screen, errors on the page, failed requests, page speed, the pages before this one, and more. Each with an example.',
    },
    {
      enter: open('improve'), target: q('#improve .sec-content'), title: 'Ticket fields',
      body: 'Expected, Actual, Steps and Severity on notes, with your team\'s rules for what each severity means. Improve uses these rules.',
    },
    {
      enter: open('connect-ai'), target: q('#connect-ai .sec-content'), title: 'Connect AI',
      body: `Pick the model Improve uses to draft tickets, in three steps: an API key, ${__FIREFOX__ ? '' : 'Chrome\'s built-in model, '}a local Ollama, or your paired coding agent.`,
    },
    {
      enter: open('presets'), target: q('#presets .sec-content'), title: 'Team presets',
      body: 'Set up sites, destinations and rules once, export them, and let teammates import the file. Tokens are never exported.',
    },
    {
      enter: open('general'), target: q('#general .sec-content'), title: __FIREFOX__ ? 'Shortcuts' : 'Shortcut',
      body: __FIREFOX__ ? 'Alt+Shift+A opens the toolbar on any page, and Alt+Shift+N the notes sidebar. Change them on Firefox\'s shortcuts page.' : 'Alt+Shift+A opens the toolbar on any page. Change it on Chrome\'s shortcuts page.',
    },
    {
      enter: open('welcome'), target: q('#welcome .feature-grid'), title: 'Get started',
      body: 'An overview of everything the extension does, and the place to run any tour again.',
    },
    { ...FAB, enter: open('welcome') },
  ];
}

// The side panel's Replay tab: the last 3 minutes kept for the active tab (on sites with
// "Keep the last 3 minutes"), on a timeline with its clicks, page loads and problems. The
// tester drags a time range, previews it, and makes a replay of it: a flow with no video
// that opens in the toolbar's flow form, to send like any recorded flow.

import { flowTimeline, type FlowEvent, type ReplayMoment } from '@agentic-ui/core';
import { activityClock, sliceReplay, KEPT_ACTIVE_MS, KEPT_BYTES_MAX, KEPT_SNAPSHOT_MAX, KEPT_TABS_MAX, keptKey, PROBLEM_TAG, type KeptMeta } from './flow/messages.js';
import { keptEvents } from './flow/store.js';
import type { ReplayData } from './replay/player.js';
import { originOf, send, siteSettings } from './shared.js';
import { h } from './ui.js';

export const REPLAY_CSS = /* css */ `
.kept-head { display: flex; align-items: center; gap: 8px; margin: 14px 2px 4px; }
.kept-head .state { font-size: 12px; color: var(--muted); }
.kept-head .state.on::before { content: ''; display: inline-block; width: 7px; height: 7px; border-radius: 50%; background: var(--danger); margin-right: 6px; vertical-align: 1px; }
.kept-head .spacer { flex: 1; }
.timeline { position: relative; height: 34px; margin: 18px 8px 4px; border-radius: 8px; background: var(--raised); }
.timeline .sel { position: absolute; top: 0; bottom: 0; background: var(--accent-soft); border-left: 2px solid var(--accent); border-right: 2px solid var(--accent); }
.timeline .mark { position: absolute; top: 7px; width: 2px; height: 20px; margin-left: -1px; border-radius: 1px; background: var(--faint); }
.timeline .mark.page { background: #3b82f6; top: 3px; height: 28px; }
.timeline .mark.error { background: var(--danger); }
.timeline .mark.warning { background: var(--pending); }
.timeline .mark.network { background: #f97316; }
.range { position: relative; height: 20px; margin: 0 8px; }
.range input { position: absolute; inset: 0; width: 100%; margin: 0; pointer-events: none; background: none; -webkit-appearance: none; appearance: none; }
.range input::-webkit-slider-runnable-track { background: none; }
.range input::-webkit-slider-thumb { pointer-events: auto; -webkit-appearance: none; width: 14px; height: 14px; border-radius: 50%; background: var(--accent); border: 2px solid var(--surface); box-shadow: 0 0 0 1px var(--accent); cursor: ew-resize; }
.range input:focus-visible::-webkit-slider-thumb { box-shadow: 0 0 0 3px var(--accent-soft), 0 0 0 1px var(--accent); }
.range-label { display: flex; justify-content: space-between; margin: 2px 8px 0; font-size: 12px; color: var(--muted); font-variant-numeric: tabular-nums; }
.range-label strong { color: var(--fg); font-weight: 600; }
.moments { list-style: none; margin: 10px 0 0; padding: 0; display: grid; gap: 1px; max-height: 260px; overflow: auto; }
.moments li { font-size: 12.5px; }
.moments li.none { display: grid; grid-template-columns: auto 1fr; gap: 10px; padding: 5px 8px; }
.moments .moment { all: unset; box-sizing: border-box; width: 100%; display: grid; grid-template-columns: auto 1fr; gap: 10px; padding: 5px 8px; border-radius: 6px; cursor: pointer; }
.moments .moment:hover { background: var(--raised); }
.moments .moment:focus-visible { outline: 2px solid var(--accent); }
.presets { display: flex; gap: 4px; flex-wrap: wrap; margin: 8px 6px 0; }
.moments .ago { color: var(--faint); font-variant-numeric: tabular-nums; white-space: nowrap; }
.moments .k-error, .moments .k-network { color: var(--danger); }
.moments .k-warning { color: var(--warn); }
.moments .k-page { color: #3b82f6; }
.moments .what { overflow-wrap: anywhere; }
#kept-preview { margin-top: 12px; }
/* The Cost section is turned off for now (see costSection below).
.cost { margin: 18px 0 8px; border-top: 1px solid var(--line); padding-top: 4px; }
.cost dl { display: grid; grid-template-columns: auto 1fr; gap: 7px 12px; margin: 0 2px; font-size: 12.5px; align-items: baseline; }
.cost dt { color: var(--muted); white-space: nowrap; }
.cost dd { margin: 0; font-variant-numeric: tabular-nums; }
.cost .sub { color: var(--faint); font-size: 11.5px; margin-left: 4px; }
.cost .meter { display: block; height: 4px; margin-top: 4px; border-radius: 2px; background: var(--raised); overflow: hidden; }
.cost .meter i { display: block; height: 100%; background: var(--accent); }
.cost .meter.warn i { background: var(--pending); }
.cost .meter.over i { background: var(--danger); }
.cost .cost-note { margin: 10px 2px 0; font-size: 11.5px; color: var(--faint); } */
`;

export interface ReplayTab {
  show(root: HTMLElement): Promise<void>;
  hide(): void;
}

interface RrEvent { type: number; timestamp: number; data: any } // eslint-disable-line @typescript-eslint/no-explicit-any

/** "1:05" from milliseconds. */
const clock = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
/** The range handles move in steps of this many ms of activity. */
const RANGE_STEP = 250;
/** New activity redraws the timeline after this long, at most. */
const LIVE_REDRAW_MS = 3000;

const STATE_TEXT: Record<KeptMeta['state'], string> = {
  on: 'Keeping the last 3 minutes of activity',
  idle: 'Keeping the last 3 minutes of activity · idle now, so nothing is recorded',
  hidden: 'Paused while the tab is in the background',
  busy: 'Paused for 30 seconds: the page is changing too fast',
  'too-large': 'Not kept on this page: it\'s too large',
  off: 'Not keeping this page',
};

let playerScript: Promise<void> | null = null;
function loadPlayer(): Promise<{ mount: (target: HTMLElement, data: ReplayData) => () => void }> {
  playerScript ??= new Promise<void>((resolve, reject) => {
    document.head.append(h('script', { src: 'replay-player.js', onload: () => resolve(), onerror: () => reject(new Error('The replay player didn\'t load.')) }));
  });
  return playerScript.then(() => (globalThis as unknown as { AgenticUiReplay: { mount: (t: HTMLElement, d: ReplayData) => () => void } }).AgenticUiReplay);
}

// The Cost section ("Cost, live") is turned off for now: commented out, with its CSS and the
// places it was shown. To bring it back, uncomment these and the lines marked "Cost".
// const mb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(0, Math.round(n / 1024))} KB`);
//
// function meter(value: number, max: number): HTMLElement {
//   const f = max > 0 ? value / max : 0;
//   return h('span', { class: `meter${f > 1 ? ' over' : f > 0.8 ? ' warn' : ''}`, role: 'meter', 'aria-valuemin': '0', 'aria-valuemax': String(max), 'aria-valuenow': String(Math.round(value)) },
//     h('i', { style: `width: ${Math.min(100, f * 100).toFixed(1)}%` }));
// }
//
// /**
//  * The Cost section: what keeping this tab costs, live. Storage comes from the service
//  * worker's record of the tab's pieces; the rest the page measures and sends with each
//  * batch (about every 2 seconds while the tester is active).
//  */
// function costSection(tabId: number): { el: HTMLElement; dispose(): void } {
//   const body = h('div');
//   const el = h('section', { class: 'cost', 'aria-label': 'What keeping this tab costs' }, h('div', { class: 'label' }, 'Cost, live'), body);
//   let meta: KeptMeta | undefined;
//   let others = { bytes: 0, tabs: 0 };
//
//   const render = () => {
//     const pieces = meta?.pieces ?? [];
//     const sheets = Object.values(meta?.css ?? {});
//     const cssStored = sheets.reduce((n, c) => n + c.stored, 0);
//     // What's on disk (compressed), and what it was before compression.
//     const bytes = pieces.reduce((n, p) => n + (p.stored ?? p.bytes), 0) + cssStored;
//     const raw = pieces.reduce((n, p) => n + p.bytes, 0) + sheets.reduce((n, c) => n + c.bytes, 0);
//     const active = pieces.reduce((n, p) => n + (p.active ?? 0), 0);
//     const st = meta?.stats;
//     const row = (k: string, ...v: Array<Node | string | null>) => [h('dt', {}, k), h('dd', {}, ...v)];
//     const ago = meta?.at ? Math.max(0, Math.round((Date.now() - meta.at) / 1000)) : null;
//     body.replaceChildren(h('dl', {},
//       ...row('Stored, this tab', `${mb(bytes)} of ${mb(KEPT_BYTES_MAX)}`,
//         h('span', { class: 'sub' }, `${raw > bytes ? `${mb(raw)} before compression · ` : ''}${pieces.length} piece${pieces.length === 1 ? '' : 's'}`), meter(bytes, KEPT_BYTES_MAX)),
//       ...row('Stylesheets', sheets.length ? `${mb(cssStored)}` : '–', sheets.length ? h('span', { class: 'sub' }, `${sheets.length} stored once, shared by every snapshot`) : null),
//       ...row('Activity kept', `${clock(active)} of ${clock(KEPT_ACTIVE_MS)}`, meter(active, KEPT_ACTIVE_MS)),
//       ...row('Stored, all tabs', `${mb(bytes + others.bytes)}`, h('span', { class: 'sub' }, `${1 + others.tabs} of ${KEPT_TABS_MAX} tabs at most`)),
//       ...row('Per minute of activity', active > 5000 ? `${mb((bytes / active) * 60_000)}` : '–', h('span', { class: 'sub' }, 'stored')),
//       ...row('Last snapshot', st?.snapshot ? `${mb(st.snapshot.bytes)} of ${mb(KEPT_SNAPSHOT_MAX)} allowed` : '–',
//         st?.snapshot ? h('span', { class: 'sub' }, 'the page without its stylesheets · ') : null,
//         st?.snapshot ? h('span', { class: 'sub' }, `${st.snapshot.ms ? `blocked the page ${st.snapshot.ms} ms · ` : ''}${st.snapshots} taken`) : null,
//         st?.snapshot ? meter(st.snapshot.bytes, KEPT_SNAPSHOT_MAX) : null),
//       ...row('Elements tracked', st ? st.nodes.toLocaleString() : '–'),
//       ...row('Recorder work', st && st.windowMs > 0 ? `${((st.workMs / st.windowMs) * 1000).toFixed(1)} ms per second` : '–',
//         st && st.windowMs > 0 ? h('span', { class: 'sub' }, `${((st.workMs / st.windowMs) * 100).toFixed(2)}% of the page's time`) : null),
//       ...row('Page memory', st?.heap ? mb(st.heap) : '–', h('span', { class: 'sub' }, 'the whole page\'s JavaScript, for scale')),
//       ...row('Updated', ago === null ? '–' : ago < 2 ? 'just now' : `${ago} s ago`, h('span', { class: 'sub' }, STATE_TEXT[meta?.state ?? 'off'].split(' · ')[0]!.toLowerCase())),
//     ), h('p', { class: 'cost-note' }, 'Measured in the page. Recorder work is the extension\'s own handling of what rrweb records; rrweb watching the page for changes adds a little more. Nothing is stored or measured while you\'re idle.'));
//   };
//
//   const load = async () => {
//     const all = await chrome.storage.session.get(null);
//     meta = all[keptKey(tabId)] as KeptMeta | undefined;
//     const rest = Object.entries(all).filter(([k]) => k.startsWith('kept:') && k !== keptKey(tabId)).map(([, v]) => v as KeptMeta);
//     others = {
//       bytes: rest.reduce((n, m) => n + m.pieces.reduce((x, p) => x + (p.stored ?? p.bytes), 0) + Object.values(m.css ?? {}).reduce((x, c) => x + c.stored, 0), 0),
//       tabs: rest.length,
//     };
//     render();
//   };
//   const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
//     if (area === 'session' && Object.keys(changes).some((k) => k.startsWith('kept:'))) void load();
//   };
//   chrome.storage.onChanged.addListener(onChanged);
//   // "Updated … ago" keeps counting between batches.
//   const tick = setInterval(render, 1000);
//   void load();
//   return { el, dispose: () => { chrome.storage.onChanged.removeListener(onChanged); clearInterval(tick); } };
// }

export function replayTab(): ReplayTab {
  let root: HTMLElement | null = null;
  let unmount: (() => void) | null = null;
  // The range, in ms since the epoch: kept across redraws while the same tab is shown. As new
  // activity comes in, `follow` says what it does: 'slide' keeps its length (`len`, ms of
  // activity) and ends at the newest (quick ranges); 'anchor' keeps its start and grows to
  // the newest (a moment clicked, or the end handle dragged to the end); null stays put.
  let range: { tab: number; from: number; to: number; follow: 'slide' | 'anchor' | null; len: number } | null = null;
  // Redrawn as new activity is kept, unless the tester is busy with the range or a preview.
  let shownTab: number | null = null;
  let redrawTimer: ReturnType<typeof setTimeout> | undefined;
  let interacting = false;
  const onKept = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
    // A site's settings changed (say "Keep the last 3 minutes" was just turned on): show it now.
    if (area === 'sync' && Object.keys(changes).some((k) => k.startsWith('site:'))) { if (root && !interacting && !unmount && !busy) void draw(); return; }
    if (area !== 'session' || shownTab === null || !(keptKey(shownTab) in changes)) return;
    clearTimeout(redrawTimer);
    redrawTimer = setTimeout(() => { if (root && !interacting && !unmount && !busy) void draw(); }, LIVE_REDRAW_MS);
  };
  let message: { text: string; error: boolean } | null = null;
  let busy = false;
  // Cost: let cost: { el: HTMLElement; dispose(): void } | null = null;

  const onTabChange = () => { if (root) void draw(); };

  /** Clear, then "Clear all tabs?" to confirm it (for 4 seconds). */
  function clearButton(): HTMLButtonElement {
    let armed: ReturnType<typeof setTimeout> | undefined;
    const b = h('button', { class: 'btn sm ghost', type: 'button', 'data-action': 'kept-clear', title: 'Delete what\'s kept, in every tab. Replays already made stay.' }, 'Clear') as HTMLButtonElement;
    b.addEventListener('click', () => {
      if (!armed) {
        b.textContent = 'Clear all tabs?';
        b.classList.add('danger');
        armed = setTimeout(() => { armed = undefined; b.textContent = 'Clear'; b.classList.remove('danger'); }, 4000);
        return;
      }
      clearTimeout(armed);
      b.disabled = true;
      void clear();
    });
    return b;
  }

  /** Deletes the kept minutes of every tab. Keeping goes on: pages start again with a new snapshot. */
  async function clear(): Promise<void> {
    unmount?.();
    unmount = null;
    range = null;
    try {
      await send({ type: 'kept-clear' });
      message = { text: 'Cleared. What happens from now on is kept again.', error: false };
    } catch (err) {
      message = { text: err instanceof Error ? err.message : String(err), error: true };
    }
    await draw();
  }

  async function draw(): Promise<void> {
    const el = root;
    if (!el) return;
    unmount?.();
    unmount = null;
    // Cost: cost?.dispose(); cost = null;
    const all = await chrome.tabs.query({ currentWindow: true });
    let tab = all.find((t) => t.active);
    // Opened as a tab itself (not as the side panel): the page used last in the window.
    const self = await chrome.tabs.getCurrent().catch(() => undefined);
    // Firefox may hide the other tabs' URLs: those count too, and their site is asked for below.
    if (self && tab?.id === self.id) tab = all.filter((t) => t.id !== self.id && (t.url === undefined || originOf(t.url))).sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
    // Firefox may leave the URL out of the tab: the service worker knows the tab's site.
    const origin = originOf(tab?.url) ?? (tab?.id !== undefined ? await send<string | null>({ type: 'tab-origin', tabId: tab.id }).catch(() => null) : null);
    if (!tab?.id || !origin) {
      el.replaceChildren(h('div', { class: 'empty' }, h('p', {}, h('strong', {}, 'No page here')), h('p', {}, 'Open a page of a site you test. Replay shows the last 3 minutes kept for it.')));
      return;
    }
    const tabId = tab.id;
    shownTab = tabId;
    const [site, meta] = await Promise.all([siteSettings(origin), chrome.storage.session.get(keptKey(tabId)).then((r) => r[keptKey(tabId)] as KeptMeta | undefined)]);
    const host = new URL(origin).host;
    if (!site.keepReplay || site.screenshots === false) {
      el.replaceChildren(h('div', { class: 'empty' },
        h('p', {}, h('strong', {}, `Not kept on ${host}`)),
        h('p', {}, site.screenshots === false
          ? 'Screenshots are off for this site, so its pages aren\'t kept: a replay holds the page\'s text.'
          : 'Turn on "Keep the last 3 minutes" for this site, and while the toolbar is on a page, its last 3 minutes are kept here (no video). When something goes wrong, pick the moments and send them like a flow.'),
        site.screenshots === false ? null : h('button', { class: 'btn sm', type: 'button', onclick: () => void send({ type: 'open-options', origin, section: `sites/${encodeURIComponent(origin)}/capture` }).catch(() => {}) }, 'Open site settings')));
      return;
    }
    const events = (await keptEvents<RrEvent>(tabId).catch(() => [] as RrEvent[])).sort((a, b) => a.timestamp - b.timestamp);
    const head = h('div', { class: 'kept-head' },
      h('span', { class: `state${meta?.state === 'on' ? ' on' : ''}` }, STATE_TEXT[meta?.state ?? 'off']),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn sm ghost', type: 'button', 'data-action': 'kept-refresh', onclick: () => { unmount?.(); unmount = null; void draw(); } }, 'Refresh'),
      clearButton());
    if (!events.some((e) => e.type === 2)) {
      // Cost: cost = costSection(tabId);
      el.replaceChildren(head, h('div', { class: 'empty' },
        h('p', {}, h('strong', {}, 'Nothing kept yet')),
        h('p', {}, 'Pages are kept while the toolbar is on them: click the extension icon on the page (or turn on "Show pins without a click" for the site). Then use the page as usual.')),
        ...(message ? [h('div', { class: `result status ${message.error ? 'error' : 'ok'}`, role: 'status' }, message.text)] : []) /* Cost: , cost.el */);
      return;
    }

    // The timeline runs on activity time: what's kept (about 3 minutes of it), with pauses
    // between the tester's actions shortened to 5 seconds, so idle time takes no room.
    const start = events[0]!.timestamp;
    const activity = activityClock(events);
    const span = Math.max(1000, activity.total);
    if (!range || range.tab !== tabId) range = { tab: tabId, from: 0, to: 0, follow: 'slide', len: 30_000 };
    if (range.follow === 'slide') range.from = activity.at(Math.max(0, span - range.len));
    if (range.follow) range.to = activity.at(span);
    const posOf = (ts: number) => Math.round(Math.min(span, Math.max(0, activity.pos(ts))));

    const problems: FlowEvent[] = events.filter((e) => e.type === 5 && e.data?.tag === PROBLEM_TAG && e.timestamp >= start)
      .map((e) => ({ t: e.timestamp - start, kind: e.data.payload.kind, message: String(e.data.payload.message ?? ''), count: 1, ...(e.data.payload.source ? { source: e.data.payload.source } : {}) }));
    const moments: ReplayMoment[] = flowTimeline({ flow: { startedAt: new Date(start).toISOString() }, events: problems, replay: { format: 'rrweb', version: '', events } });
    const pct = (p: number) => `${((p / span) * 100).toFixed(2)}%`;
    const at = (m: ReplayMoment) => posOf(start + m.t);
    const time = (ts: number) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

    const sel = h('div', { class: 'sel' });
    const timeline = h('div', { class: 'timeline', 'aria-hidden': 'true' }, sel,
      ...moments.filter((m) => m.kind !== 'input').map((m) => h('span', { class: `mark ${m.kind}`, style: `left: ${pct(at(m))}`, title: `${time(start + m.t)}: ${m.text}` })));
    const fromInput = h('input', { type: 'range', min: '0', max: String(span), step: String(RANGE_STEP), value: String(posOf(range.from)), 'aria-label': 'Start of the replay' });
    const toInput = h('input', { type: 'range', min: '0', max: String(span), step: String(RANGE_STEP), value: String(Math.max(posOf(range.to), posOf(range.from) + 1000)), 'aria-label': 'End of the replay' });
    const label = h('div', { class: 'range-label' });
    const list = h('ol', { class: 'moments', 'aria-label': 'What happened in the range' });
    const make = h('button', { class: 'btn sm primary', type: 'button', 'data-action': 'kept-make', disabled: busy }, busy ? 'Making…' : 'Make replay');
    const preview = h('button', { class: 'btn sm', type: 'button', 'data-action': 'kept-preview' }, 'Preview');
    const previewBox = h('div', { id: 'kept-preview' });

    let follow: 'slide' | 'anchor' | null = range.follow;
    const update = () => {
      let a = Number(fromInput.value);
      // A range input snaps to its step, so its end can fall short of the newest moment: within a step of the end is the end.
      let b = Number(toInput.value) > span - RANGE_STEP ? span : Number(toInput.value);
      // At least a second, start before end.
      if (b - a < 1000) { if (document.activeElement === fromInput) a = Math.max(0, b - 1000); else b = Math.min(span, a + 1000); fromInput.value = String(a); toInput.value = String(b); }
      range = { tab: tabId, from: activity.at(a), to: activity.at(b), follow: b >= span - 500 ? follow ?? 'anchor' : null, len: b - a };
      sel.style.left = pct(a);
      sel.style.width = pct(b - a);
      label.replaceChildren(
        h('span', {}, 'From ', h('strong', {}, time(range.from))),
        h('span', {}, h('strong', {}, clock(b - a)), ' of activity'),
        h('span', {}, 'to ', h('strong', {}, b >= span - 500 ? 'the end' : time(range.to))));
      // Newest first: what just went wrong is at the top.
      const inRange = moments.filter((m) => at(m) >= a && at(m) <= b).reverse();
      // Each moment starts the replay just before it, to the end.
      list.replaceChildren(...(inRange.length ? inRange.map((m) => h('li', {},
        h('button', { type: 'button', class: 'moment', title: 'Start the replay just before this', onclick: () => setRange(Math.max(0, at(m) - 2000), span, 'anchor') },
          h('span', { class: 'ago' }, time(start + m.t)),
          h('span', { class: `what k-${m.kind}` }, m.text)))) : [h('li', { class: 'none' }, h('span', {}), h('span', { class: 'what muted' }, 'No clicks, typing or problems in this range.'))]));
    };
    const setRange = (a: number, b: number, how: 'slide' | 'anchor') => { follow = how; fromInput.value = String(a); toInput.value = String(b); update(); };
    // Dragging by hand: the start stays where it's put.
    const dragged = () => { follow = null; update(); };
    fromInput.addEventListener('input', dragged);
    toInput.addEventListener('input', dragged);
    // While the tester drags or types in the range, live updates wait.
    for (const i of [fromInput, toInput]) {
      i.addEventListener('pointerdown', () => { interacting = true; });
      i.addEventListener('pointerup', () => { interacting = false; });
      i.addEventListener('focus', () => { interacting = true; });
      i.addEventListener('blur', () => { interacting = false; });
    }
    const presets = h('div', { class: 'presets', role: 'group', 'aria-label': 'Quick ranges' },
      ...([[15_000, 'Last 15 s'], [30_000, 'Last 30 s'], [60_000, 'Last minute'], [Infinity, 'All']] as const).map(([len, text]) =>
        h('button', { class: 'btn sm ghost', type: 'button', 'data-preset': String(len), disabled: len !== Infinity && span < len - 1000, onclick: () => setRange(len === Infinity ? 0 : Math.max(0, span - len), span, len === Infinity ? 'anchor' : 'slide') }, text)));
    update();

    preview.addEventListener('click', async () => {
      unmount?.();
      unmount = null;
      const r = range!;
      const data: ReplayData = {
        events: sliceReplay(events, r.from, r.to),
        startedAt: r.from,
        markers: problems.filter((p) => start + p.t >= r.from && start + p.t <= r.to).map((p) => ({ t: start + p.t - r.from, kind: p.kind, label: p.message })),
      };
      try { unmount = (await loadPlayer()).mount(previewBox, data); } catch (err) { previewBox.replaceChildren(h('p', { class: 'muted' }, err instanceof Error ? err.message : String(err))); }
    });
    make.addEventListener('click', async () => {
      const r = range!;
      busy = true;
      message = null;
      make.disabled = true;
      make.textContent = 'Making…';
      try {
        const res = await send<{ id: string; onPage: boolean }>({ type: 'kept-make', tabId, from: r.from, to: r.to });
        message = { text: res.onPage ? 'Replay made. Add a title in the toolbar on the page and send it.' : 'Replay made. It opened in a new tab: download it there, or open the toolbar on the page to send it.', error: false };
      } catch (err) {
        message = { text: err instanceof Error ? err.message : String(err), error: true };
      } finally {
        busy = false;
        void draw();
      }
    });

    el.replaceChildren(...[
      head,
      h('p', { class: 'muted', style: 'margin: 0 2px; font-size: 12px' }, `${host} · drag the two handles to pick what goes in the replay. Typed values are masked. There's no video: use Flow for that.`),
      timeline,
      h('div', { class: 'range' }, fromInput, toInput),
      label,
      presets,
      h('div', { class: 'actions' }, make, preview),
      message ? h('div', { class: `result status ${message.error ? 'error' : 'ok'}`, role: 'status' }, message.text) : null,
      previewBox,
      h('div', { class: 'label' }, 'In this range'),
      list,
      // Cost: (cost = costSection(tabId)).el,
    ].filter((x): x is NonNullable<typeof x> => !!x));
  }

  return {
    async show(r) {
      root = r;
      chrome.tabs.onActivated.addListener(onTabChange);
      chrome.storage.onChanged.addListener(onKept);
      await draw();
    },
    hide() {
      unmount?.();
      unmount = null;
      // Cost: cost?.dispose(); cost = null;
      chrome.tabs.onActivated.removeListener(onTabChange);
      chrome.storage.onChanged.removeListener(onKept);
      clearTimeout(redrawTimer);
      shownTab = null;
      root = null;
    },
  };
}

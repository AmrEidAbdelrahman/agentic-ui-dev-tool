// The flow page: plays a recorded flow and downloads it. Opened from the toolbar's
// Watch button, or when a recording ends where the toolbar isn't on the page.

import { formatBytes, formatClock } from '@agentic-ui/toolbar';
import type { Annotation } from '@agentic-ui/core';
import { replayHtml, replayMarkers } from './flow/replay.js';
import { deleteFlow, flowFileName, flowReplayEvents, flowVideo, getFlow, videoless, type FlowRecord } from './flow/store.js';
import type { ReplayData } from './replay/player.js';
import { annotationsKey } from './shared.js';
import { h, injectCss } from './ui.js';

injectCss();
document.head.append(h('style', {}, /* css */ `
body { padding: 28px 16px 60px; }
.page { max-width: 960px; margin: 0 auto; display: grid; gap: 16px; }
header p { margin: 4px 0 0; }
video { width: 100%; max-height: 70vh; border-radius: 12px; background: #000; display: block; }
video[hidden] { display: none; }
.meta { display: flex; flex-wrap: wrap; gap: 6px 18px; margin: 0; }
.meta div { display: flex; gap: 6px; }
.meta dt { color: var(--muted); }
.meta dd { margin: 0; font-variant-numeric: tabular-nums; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; }
a.btn { text-decoration: none; }
.view-tabs { display: flex; gap: 4px; }
.view-tabs .btn[aria-selected="true"] { background: var(--accent-soft); color: var(--accent); }
#replay { min-height: 200px; }
`));

/** Loads replay-player.js once: it puts AgenticUiReplay on the page. */
let playerScript: Promise<void> | null = null;
function loadPlayer(): Promise<{ mount: (target: HTMLElement, data: ReplayData) => () => void }> {
  playerScript ??= new Promise<void>((resolve, reject) => {
    document.head.append(h('script', { src: 'replay-player.js', onload: () => resolve(), onerror: () => reject(new Error('The replay player didn\'t load.')) }));
  });
  return playerScript.then(() => (globalThis as unknown as { AgenticUiReplay: { mount: (t: HTMLElement, d: ReplayData) => () => void } }).AgenticUiReplay);
}

/** The flow's steps: the notes added while it recorded. */
async function flowSteps(flow: FlowRecord): Promise<Annotation[]> {
  const key = annotationsKey(flow.origin);
  const all = ((await chrome.storage.local.get(key))[key] as Annotation[] | undefined) ?? [];
  return all.filter((a) => a.flow?.id === flow.id).sort((a, b) => a.flow!.step - b.flow!.step);
}

const ENDED_BY: Record<string, string> = {
  limit: 'Stopped at the 5-minute limit.',
  ended: 'The recording stopped on its own.',
  'tab-closed': 'Stopped when the tab closed.',
};

async function main(): Promise<void> {
  const page = h('div', { class: 'page' });
  document.body.append(page);
  const id = new URLSearchParams(location.search).get('id') ?? '';
  const [flow, video, events] = await Promise.all([getFlow(id), flowVideo(id), flowReplayEvents<ReplayData['events'][number]>(id).catch(() => null)]);
  if (flow?.issue && !video && !events?.length) {
    page.append(h('header', {}, h('h1', {}, `Sent to ${flow.issue.key}`),
      h('p', { class: 'muted' }, `The ${videoless(flow) ? 'replay is' : 'video is'} attached to the issue, so it was removed from your browser.`)),
      h('div', { class: 'actions' }, h('a', { class: 'btn primary', href: flow.issue.url, target: '_blank', rel: 'noopener noreferrer' }, `Open ${flow.issue.key}`)));
    return;
  }
  // A replay made from the kept minutes, or a flow recorded in Firefox, has no video, only the replay.
  if (!flow || (!video && !(videoless(flow) && events?.length))) {
    page.append(h('header', {}, h('h1', {}, 'Flow not found'), h('p', { class: 'muted' }, 'It may have been deleted.')));
    return;
  }

  const started = new Date(flow.startedAt);
  document.title = `Flow · ${new URL(flow.origin).host}`;
  const url = video ? URL.createObjectURL(video) : '';
  const ext = flow.mimeType.startsWith('video/mp4') ? 'mp4' : 'webm';
  const player = h('video', { src: url, controls: true, playsinline: true, hidden: !video });
  // Video + replay: a tab for each. The replay player loads when its tab is first opened.
  const replayBox = h('div', { id: 'replay', hidden: true });
  let replayData: ReplayData | null = null;
  const replay = events?.length ? async () => {
    replayData ??= { events, startedAt: flow.startedAt, markers: replayMarkers(await flowSteps(flow), flow.events ?? []) };
    return replayData;
  } : null;
  let mounted = false;
  const show = async (which: 'video' | 'replay') => {
    player.hidden = which !== 'video';
    replayBox.hidden = which !== 'replay';
    tabs?.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === which)));
    if (which === 'video') return;
    player.pause();
    if (mounted || !replay) return;
    mounted = true;
    try {
      (await loadPlayer()).mount(replayBox, await replay());
    } catch (err) {
      replayBox.replaceChildren(h('p', { class: 'muted' }, err instanceof Error ? err.message : String(err)));
    }
  };
  const tabs = replay && video ? h('div', { class: 'view-tabs', role: 'tablist', 'aria-label': 'View' },
    h('button', { class: 'btn sm', type: 'button', role: 'tab', 'data-view': 'video', 'aria-selected': 'true', onclick: () => void show('video') }, 'Video'),
    h('button', { class: 'btn sm', type: 'button', role: 'tab', 'data-view': 'replay', 'aria-selected': 'false', onclick: () => void show('replay') }, 'Replay')) : null;
  const downloadReplay = replay ? h('button', {
    class: 'btn', type: 'button',
    onclick: async (e: Event) => {
      const b = e.currentTarget as HTMLButtonElement;
      b.disabled = true;
      try {
        const file = await replayHtml(flow, '', await replay());
        const a = h('a', { href: URL.createObjectURL(file), download: 'flow-replay.html' });
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      } finally { b.disabled = false; }
    },
  }, 'Download replay') : null;

  page.append(
    h('header', {},
      h('h1', {}, flow.kept ? 'Replay made' : 'Flow recorded'),
      h('p', { class: 'muted' }, flow.kept ? 'A replay of part of the last minutes kept in your browser, with the page\'s problems marked. It has no video.'
        : videoless(flow) ? `${flow.endedBy ? `${ENDED_BY[flow.endedBy] ?? ''} ` : ''}A replay of the page, with your steps and the page's problems marked. It has no video.` : flow.endedBy ? ENDED_BY[flow.endedBy] ?? '' : replay ? 'Your recording of the tab, and a replay of the page: open Replay to step through it, with your steps and the page\'s problems marked.' : 'Your recording of the tab.')),
    ...(tabs ? [tabs] : []),
    // A replay made from the kept minutes has no video: no player for one.
    ...(video ? [player] : []),
    replayBox,
    h('dl', { class: 'meta' },
      ...([
        ['Site', new URL(flow.origin).host],
        ['Recorded', started.toLocaleString()],
        ['Length', flow.durationMs !== undefined ? formatClock(flow.durationMs) : '–'],
        ...(video ? [['Size', formatBytes(video.size)] as const, ['Video', `${flow.width}×${flow.height}, ${ext.toUpperCase()}`] as const] : []),
        ...(events?.length ? [['Replay', `${events.length.toLocaleString()} events, inputs masked`] as const] : []),
      ] as const).map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))),
    h('div', { class: 'actions' },
      video ? h('a', { class: 'btn primary', href: url, download: flowFileName(flow) }, 'Download') : null,
      downloadReplay,
      flow.issue ? h('a', { class: 'btn', href: flow.issue.url, target: '_blank', rel: 'noopener noreferrer' }, `Open ${flow.issue.key}`) : null,
      flow.slack ? h('a', { class: 'btn', href: flow.slack.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open in Slack') : null,
      h('button', {
        class: 'btn danger', type: 'button',
        onclick: async () => {
          if (!confirm('Delete this recording? This can\'t be undone.')) return;
          await deleteFlow(flow.id);
          if (url) URL.revokeObjectURL(url);
          page.replaceChildren(h('header', {}, h('h1', {}, 'Flow deleted')));
        },
      }, 'Delete')),
  );
  if (!video) void show('replay');
}

void main();

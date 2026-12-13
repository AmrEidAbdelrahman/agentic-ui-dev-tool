// A flow's replay, ready to attach: the rrweb events and flow-replay.html, a single file
// with the player and the recording built in that plays in any browser.

import type { Annotation, FlowEvent, FlowIssue } from '@agentic-ui/core';
import type { ReplayData, ReplayMarker } from '../replay/player.js';
import { flowReplayEvents, type FlowRecord } from './store.js';

/** rrweb's version, for flow.json: the events' format follows it. */
export const RRWEB_VERSION = '2.2.0';

const PROBLEM_LABEL: Record<FlowEvent['kind'], string> = { error: 'error', warning: 'warning', network: 'network' };

/** The steps and problems as the player's markers. */
export function replayMarkers(steps: Annotation[], events: FlowEvent[]): ReplayMarker[] {
  return [
    ...steps.filter((a) => a.flow).map((a) => ({ t: a.flow!.t, kind: 'step' as const, label: `${a.flow!.step}: ${a.comment.replace(/\s+/g, ' ').slice(0, 200)}` })),
    ...events.map((e) => ({ t: e.t, kind: PROBLEM_LABEL[e.kind] as ReplayMarker['kind'], label: `${e.message.slice(0, 200)}${e.count > 1 ? ` ×${e.count}` : ''}` })),
  ].sort((a, b) => a.t - b.t);
}

let playerJs: Promise<string> | null = null;
/** replay-player.js, from the extension's own files. */
function player(): Promise<string> {
  playerJs ??= fetch(chrome.runtime.getURL('replay-player.js')).then((r) => {
    if (!r.ok) throw new Error('The replay player is missing from the extension.');
    return r.text();
  });
  return playerJs;
}

const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** JSON that can sit in a script element. */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

/** flow-replay.html: the player, the events and the markers in one file. */
export async function replayHtml(flow: Pick<FlowRecord, 'startedAt' | 'durationMs' | 'page'>, title: string, data: ReplayData): Promise<Blob> {
  const js = (await player()).replace(/<\/(script)/gi, '<\\/$1');
  const heading = title.trim() || `Flow on ${flow.page.title || flow.page.url}`;
  const when = new Date(flow.startedAt).toISOString().replace('T', ' ').slice(0, 16);
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escHtml(heading)} · replay</title>
<style>
:root { color-scheme: light dark; --bg: #f6f6f8; --fg: #1d1d22; --muted: #66666f; }
@media (prefers-color-scheme: dark) { :root { --bg: #16161a; --fg: #f3f3f6; --muted: #9b9ba8; } }
body { margin: 0; background: var(--bg); color: var(--fg); font: 14px/1.5 system-ui, -apple-system, sans-serif; }
main { max-width: 1100px; margin: 0 auto; padding: 24px 16px 48px; display: grid; gap: 16px; }
h1 { font-size: 20px; margin: 0; }
p { margin: 4px 0 0; color: var(--muted); overflow-wrap: anywhere; }
</style>
</head>
<body>
<main>
<header>
<h1>${escHtml(heading)}</h1>
<p>Replay of ${escHtml(flow.page.url)}, recorded ${escHtml(when)} UTC${flow.durationMs !== undefined ? `, ${Math.round(flow.durationMs / 1000)} s` : ''}. The page is rebuilt from what was recorded: typed values are masked, and images load from the site, so some may be missing.</p>
</header>
<div id="replay"></div>
</main>
<script type="application/json" id="replay-data">${scriptJson(data)}</script>
<script>${js}</script>
<script>AgenticUiReplay.mount(document.getElementById('replay'), JSON.parse(document.getElementById('replay-data').textContent));</script>
</body>
</html>
`;
  return new Blob([html], { type: 'text/html' });
}

/** The flow's replay for a tracker's FlowIssue, or nothing when it was recorded as video only. */
export async function replayForIssue(flow: FlowRecord, title: string, steps: Annotation[]): Promise<Pick<FlowIssue, 'replay'>> {
  if (!flow.replay) return {};
  const events = await flowReplayEvents<ReplayData['events'][number]>(flow.id).catch(() => null);
  if (!events?.length) return {};
  const html = await replayHtml(flow, title, { events, startedAt: flow.startedAt, markers: replayMarkers(steps, flow.events ?? []) }).catch(() => null);
  return html ? { replay: { events, version: RRWEB_VERSION, html } } : {};
}

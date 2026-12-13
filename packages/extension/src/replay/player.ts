// The replay player: rrweb-player with the flow's steps and problems as markers on its
// timeline, and a list of them that jumps there. Built as replay-player.js (an IIFE):
// the flow page loads it, and flow-replay.html carries it inline so the file plays
// anywhere, with no extension and no network for the player itself.

import Player from 'rrweb-player';
import playerCss from 'rrweb-player/dist/style.css';

export interface ReplayMarker {
  /** Ms from the start of the recording. */
  t: number;
  kind: 'step' | 'error' | 'warning' | 'network';
  label: string;
}

export interface ReplayData {
  events: Array<{ type: number; timestamp: number; data: unknown }>;
  /** When the recording started, ms since the epoch: markers count from here. */
  startedAt: number;
  markers: ReplayMarker[];
}

const COLORS: Record<ReplayMarker['kind'], string> = { step: '#7b6fff', error: '#ef4444', warning: '#f59e0b', network: '#f97316' };
const KIND_LABEL: Record<ReplayMarker['kind'], string> = { step: 'Step', error: 'Error', warning: 'Warning', network: 'Failed request' };

const CSS = /* css */ `
.aui-replay { display: grid; gap: 14px; }
.aui-replay .rr-player { box-shadow: none; border-radius: 12px; overflow: hidden; background: #fff; }
.aui-replay .rr-controller { border-radius: 0 0 12px 12px; }
.aui-markers { display: grid; gap: 2px; margin: 0; padding: 0; list-style: none; }
.aui-markers button { all: unset; box-sizing: border-box; width: 100%; display: grid; grid-template-columns: 52px 10px 1fr; gap: 10px; align-items: baseline; padding: 6px 10px; border-radius: 8px; cursor: pointer; font: 13px/1.4 system-ui, sans-serif; color: inherit; }
.aui-markers button:hover { background: rgba(127, 127, 127, 0.12); }
.aui-markers button:focus-visible { outline: 2px solid #7b6fff; }
.aui-markers .at { font-variant-numeric: tabular-nums; opacity: 0.65; }
.aui-markers .dot { width: 8px; height: 8px; border-radius: 50%; align-self: center; }
.aui-markers .kind { font-weight: 600; margin-right: 6px; }
.aui-markers .what { overflow-wrap: anywhere; }
`;

const clock = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Plays the replay in `target`, sized to its width. Returns a function that removes it. */
export function mount(target: HTMLElement, data: ReplayData): () => void {
  if (!document.getElementById('aui-replay-css')) {
    const style = el('style');
    style.id = 'aui-replay-css';
    style.textContent = `${playerCss}\n${CSS}`;
    document.head.append(style);
  }
  const events = data.events.slice().sort((a, b) => a.timestamp - b.timestamp);
  const first = events[0]?.timestamp ?? data.startedAt;
  // The markers as custom events: rrweb-player draws them on its timeline, in their tag's color.
  const markers = data.markers.slice().sort((a, b) => a.t - b.t);
  for (const m of markers) events.push({ type: 5, timestamp: Math.max(first, data.startedAt + m.t), data: { tag: m.kind, payload: { label: m.label } } });
  events.sort((a, b) => a.timestamp - b.timestamp);

  const root = el('div', 'aui-replay');
  const stage = el('div');
  root.append(stage);
  target.replaceChildren(root);
  const meta = events.find((e) => e.type === 4)?.data as { width?: number; height?: number } | undefined;
  const width = Math.max(320, Math.round(target.clientWidth || 960));
  const ratio = meta?.width && meta.height ? meta.height / meta.width : 9 / 16;
  const player = new Player({
    target: stage,
    props: {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      events: events as any,
      width,
      height: Math.min(Math.round(width * ratio), Math.round(innerHeight * 0.7)),
      autoPlay: false,
      showController: true,
      skipInactive: true,
      tags: COLORS,
      mouseTail: false,
    } as ConstructorParameters<typeof Player>[0]['props'],
  });

  // A replay made from kept minutes starts at the snapshot before the range: open it at the range's start.
  if (data.startedAt > first) player.goto(data.startedAt - first, false);

  if (markers.length) {
    const list = el('ul', 'aui-markers');
    list.setAttribute('aria-label', 'Steps and problems');
    for (const m of markers) {
      const b = el('button');
      b.type = 'button';
      const dot = el('span', 'dot');
      dot.style.background = COLORS[m.kind];
      const what = el('span', 'what');
      what.append(el('span', 'kind', KIND_LABEL[m.kind]), document.createTextNode(m.label));
      b.append(el('span', 'at', clock(m.t)), dot, what);
      b.title = 'Jump to this moment';
      b.addEventListener('click', () => player.goto(Math.max(0, data.startedAt + m.t - first), false));
      const li = el('li');
      li.append(b);
      list.append(li);
    }
    root.append(list);
  }
  return () => { player.$destroy(); root.remove(); };
}

(globalThis as unknown as { AgenticUiReplay: { mount: typeof mount } }).AgenticUiReplay = { mount };

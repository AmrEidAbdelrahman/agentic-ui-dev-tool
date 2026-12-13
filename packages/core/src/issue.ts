// What an issue tracker (Jira, Azure DevOps) files for a note or a recorded flow, as
// plain text lines. Each handler renders these in its own format (Jira's ADF, Azure
// DevOps' HTML), so every tracker's issues say the same things.

import { annotationToMarkdown } from './markdown.js';
import { noteLead } from './report.js';
import type { FlowReplay } from './replay.js';
import type { Annotation, ElementInfo, FlowCounts, FlowEvent, Rect } from './types.js';

/** The longest title Jira and Azure DevOps accept. */
export const ISSUE_TITLE_MAX = 255;

export function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

/** The element a note is mainly about. */
export function primaryElement(a: Annotation): ElementInfo | undefined {
  return a.target.kind === 'text' ? a.target.element : a.target.elements[0];
}

/** `[UI] <component or element text>: <start of the comment>`, at most 255 characters. */
export function issueTitle(a: Annotation): string {
  // A title the tester confirmed (Improve or the form) is used as it is.
  if (a.report?.title?.trim()) return truncate(a.report.title.replace(/\s+/g, ' ').trim(), ISSUE_TITLE_MAX);
  const el = primaryElement(a);
  const text = el?.anchors.text ? `"${truncate(el.anchors.text, 40)}"` : '';
  const what = [el?.component?.name, text].filter(Boolean).join(' ') || (el ? `<${el.tag}>` : a.target.kind);
  const comment = a.comment.replace(/\s+/g, ' ').trim();
  return truncate(`[UI] ${what}: ${truncate(comment, 120)}`, ISSUE_TITLE_MAX);
}

/** The title of an issue for several notes. */
export function batchTitle(batch: Annotation[]): string {
  return truncate(`[UI] ${batch.length} notes on ${new URL(batch[0]!.page.url).pathname}`, ISSUE_TITLE_MAX);
}

/** The settings' comma-separated labels (default `agentic-ui`), plus the environment. */
export function issueLabels(labels: string | undefined, env?: string): string[] {
  const list = (labels || 'agentic-ui').split(',').map((l) => l.trim()).filter(Boolean);
  if (env) list.push(env);
  return [...new Set(list)];
}

/** The annotation as attached and embedded: the screenshot image is left out (it is its own attachment). */
export function agentJson(a: Annotation, dropStyles = false): Annotation {
  const copy = structuredClone(a);
  if (copy.screenshot) (copy.screenshot as { dataUrl?: string }).dataUrl = undefined;
  for (const s of copy.moreScreenshots ?? []) (s as { dataUrl?: string }).dataUrl = undefined;
  if (dropStyles) {
    const strip = (e: ElementInfo) => { delete e.styles; };
    if (copy.target.kind === 'text') strip(copy.target.element);
    else copy.target.elements.forEach(strip);
  }
  return JSON.parse(JSON.stringify(copy)) as Annotation;
}

/** A note as stored on its issue for the team's pins: no screenshot, styles or details. */
export function noteForIssue(a: Annotation): Annotation {
  const { screenshot: _s, moreScreenshots: _m, details: _d, extensions: _e, ...rest } = agentJson(a, true);
  return rest as Annotation;
}

/** The notes in an "Agent context" JSON block, or none when it isn't ours. */
export function notesFromJson(text: string): Annotation[] {
  try {
    const v = JSON.parse(text) as unknown;
    return (Array.isArray(v) ? v : [v]).filter((a): a is Annotation =>
      !!a && typeof a === 'object' && (a as Annotation).schemaVersion === 1 && !!(a as Annotation).target);
  } catch {
    return [];
  }
}

function environmentLine(a: Annotation): string {
  const b = a.build;
  if (!b?.env && !b?.commit) return `Captured: ${a.createdAt}`;
  return `Environment: ${[b.env, b.commit ? `build ${b.commit}` : undefined].filter(Boolean).join(', ')}`;
}

/**
 * Core's markdown for one annotation, minus the heading, ID and comment the issue already
 * shows, plus the environment. With `index`, the first line is the numbered heading.
 */
export function issueDetails(a: Annotation, index?: number): string {
  const md = annotationToMarkdown(a, index ?? 1).split('\n');
  const out: string[] = [];
  for (const l of md) {
    if (index === undefined && l.startsWith('### ')) continue;
    if (l.startsWith('ID: ') || l.startsWith('Summary: ')) continue;
    // The ticket opens with the comment, or with the report's summary: then the tester's words follow here.
    if (l.startsWith('Comment: ')) { if (a.report?.summary?.trim()) out.push(`Original note: ${a.comment.replace(/\s*\n\s*/g, ' ')}`); continue; }
    out.push(l);
    if (l.startsWith('Page: ')) out.push(environmentLine(a));
  }
  const el = primaryElement(a);
  if (el && !el.component) out.push('Component: not available on this build');
  return out.join('\n');
}

/** "1. <start of the comment>", the heading of a note in a batch issue. */
export function batchHeading(a: Annotation, i: number): string {
  return `${i + 1}. ${truncate((a.report?.title || noteLead(a)).replace(/\s+/g, ' '), 80)}`;
}

export const AGENT_CONTEXT_TITLE = 'Agent context (annotation.json)';
export const JSON_TOO_LARGE = 'The annotation is too large for the description. The full JSON is in the annotation.json attachment.';

/** The JSON embedded in an issue for one note or a batch. */
export function batchJson(batch: Annotation[], dropStyles = false): Annotation | Annotation[] {
  return batch.length === 1 ? agentJson(batch[0]!, dropStyles) : batch.map((a) => agentJson(a, dropStyles));
}

/** Bytes and type of a data: URL screenshot. */
export function decodeDataUrl(dataUrl: string): { bytes: Uint8Array; type: string; ext: string } | null {
  const m = /^data:(image\/(png|jpeg|webp));base64,(.*)$/.exec(dataUrl);
  if (!m) return null;
  const bin = atob(m[3]!);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, type: m[1]!, ext: m[2] === 'jpeg' ? 'jpg' : m[2]! };
}

/** The most screenshots a note keeps: the first, and New screenshot's. */
export const MAX_SCREENSHOTS = 5;

/** A note's screenshots, the first one first. */
export function screenshotsOf(a: Annotation): Array<{ dataUrl: string; rect: Rect }> {
  return [...(a.screenshot ? [a.screenshot] : []), ...(a.moreScreenshots ?? [])];
}

/** A screenshot attachment's name, as `noteFiles` gives them: screenshot.webp, screenshot-2.webp, screenshot-1-2.webp… */
export const SCREENSHOT_FILE = /^screenshot(-\d+)*\.\w+$/;

/**
 * The files attached for a note or batch: each screenshot, then annotation.json. One note's
 * are screenshot, screenshot-2…; in a batch, note 1's are screenshot-1, screenshot-1-2…
 */
export function noteFiles(batch: Annotation[]): Array<{ name: string; blob: Blob }> {
  const out: Array<{ name: string; blob: Blob }> = [];
  batch.forEach((a, i) => {
    screenshotsOf(a).forEach((s, k) => {
      const shot = s.dataUrl ? decodeDataUrl(s.dataUrl) : null;
      if (!shot) return;
      const base = batch.length === 1 ? 'screenshot' : `screenshot-${i + 1}`;
      out.push({ name: `${base}${k ? `-${k + 1}` : ''}.${shot.ext}`, blob: new Blob([shot.bytes as BlobPart], { type: shot.type }) });
    });
  });
  out.push({ name: 'annotation.json', blob: new Blob([JSON.stringify(batchJson(batch), null, 2)], { type: 'application/json' }) });
  return out;
}

// ---- Recorded flows ----

/** A recorded flow to file as one issue: what the user wrote, and the video (or only a replay). */
export interface FlowIssue {
  title: string;
  description: string;
  /** None for a replay made from the last minutes kept in the browser: those have no video. */
  video?: Blob;
  fileName?: string;
  /** Where the recording started. */
  page: { url: string; title: string };
  startedAt: string;
  durationMs?: number;
  size: { width: number; height: number };
  /** The site's environment, e.g. staging; added as a label. */
  env?: string;
  /** Notes added while recording, in step order. Their screenshots are attached as step-N. */
  steps?: Annotation[];
  /** Problems on the page while recording. */
  events?: FlowEvent[];
  counts?: FlowCounts;
  /** Recorded with "Video + replay": the page's DOM events (in flow.json) and the player with them built in (flow-replay.html). */
  replay?: { events: FlowReplay['events']; version: string; html: Blob };
}

/** The replay file attached next to the video: opens in any browser. */
export const FLOW_REPLAY_FILE = 'flow-replay.html';

/** What filing a flow returns. */
export interface FlowFiled {
  /** e.g. SHOP-142, or 1234 for an Azure DevOps work item. */
  key: string;
  url: string;
  /** False when the video couldn't be attached; `message` says why. */
  attached: boolean;
  message: string;
}

export const clock = (ms: number) => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
export const megabytes = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

/** Problems listed in the description; the rest are in flow.json. */
export const FLOW_EVENTS_IN_DESCRIPTION = 40;

const KIND: Record<FlowEvent['kind'], { one: string; many: string; tag: string }> = {
  error: { one: 'error', many: 'errors', tag: 'Error' },
  warning: { one: 'warning', many: 'warnings', tag: 'Warning' },
  network: { one: 'failed request', many: 'failed requests', tag: 'Network' },
};

/** "3 errors, 1 warning", or '' when there were none. */
export function problemSummary(c: FlowCounts | undefined): string {
  if (!c) return '';
  return (['error', 'warning', 'network'] as const).filter((k) => c[k] > 0).map((k) => `${c[k]} ${c[k] === 1 ? KIND[k].one : KIND[k].many}`).join(', ');
}

/** One step: when, what was picked, and the comment. */
export function flowStepLine(a: Annotation): string {
  const what = issueTitle(a).replace(/^\[UI\] /, '');
  let path = '';
  try { path = new URL(a.page.url).pathname; } catch { /* none */ }
  const shot = a.screenshot ? ` (step-${a.flow?.step ?? '?'} screenshot)` : '';
  return `${clock(a.flow?.t ?? 0)} · ${truncate(what, 300)}${path ? ` · ${path}` : ''}${shot}`;
}

export function flowEventLine(e: FlowEvent): string {
  const where = [e.source, e.page].filter(Boolean).join(', ');
  return `${clock(e.t)} · ${KIND[e.kind].tag}: ${truncate(e.message, 300)}${where ? ` (${where})` : ''}${e.count > 1 ? ` ×${e.count}` : ''}`;
}

/** A flow's description as sections, for a handler to render: the user's text, steps, problems, and what was recorded. */
export interface FlowSections {
  text: string;
  steps: string[];
  /** Null when there were no problems. */
  problems: { heading: string; lines: string[]; more: string | null } | null;
  facts: string[];
}

export function flowSections(f: FlowIssue): FlowSections {
  const events = f.events ?? [];
  const summary = problemSummary(f.counts);
  const listed = events.slice(0, FLOW_EVENTS_IN_DESCRIPTION);
  const more = events.length - listed.length;
  return {
    text: f.description.trim(),
    steps: (f.steps ?? []).map(flowStepLine),
    problems: summary ? { heading: `Problems while recording: ${summary}`, lines: listed.map(flowEventLine), more: more > 0 ? `${more} more in flow.json.` : null } : null,
    facts: [
      `Page: ${f.page.title ? `${f.page.title} – ` : ''}${f.page.url}`,
      `Recorded: ${f.startedAt.replace('T', ' ').slice(0, 16)} UTC`,
      ...(f.durationMs !== undefined ? [`Length: ${clock(f.durationMs)}`] : []),
      ...(f.video ? [`Video: ${f.size.width}×${f.size.height}, attached as ${f.fileName}`] : []),
      ...(f.replay ? [`Replay: ${FLOW_REPLAY_FILE} (open it in a browser to replay the page, inputs masked); the DOM events are in flow.json${f.video ? '' : '. There is no video: this replay was made from the minutes the browser kept'}`] : []),
      ...(f.env ? [`Environment: ${f.env}`] : []),
    ],
  };
}

/** A flow's title: what the user wrote, or where it was recorded. */
export function flowTitle(f: FlowIssue): string {
  let path = f.page.url;
  try { path = new URL(f.page.url).pathname; } catch { /* keep as is */ }
  return truncate(f.title.trim() || `Flow on ${path}`, ISSUE_TITLE_MAX);
}

/** Everything about the flow for an agent or a script: the steps (without images) and every problem. */
export function flowJson(f: FlowIssue): unknown {
  return {
    flow: { page: f.page, startedAt: f.startedAt, durationMs: f.durationMs, size: f.size, env: f.env, video: f.fileName, counts: f.counts },
    steps: (f.steps ?? []).map((a) => agentJson(a, true)),
    events: f.events ?? [],
    ...(f.replay ? { replay: { format: 'rrweb', version: f.replay.version, events: f.replay.events } satisfies FlowReplay } : {}),
  };
}

/** The steps' screenshots, flow.json and, with a replay, flow-replay.html: attached next to the video. */
export function flowFiles(f: FlowIssue): Array<{ name: string; blob: Blob }> {
  const out: Array<{ name: string; blob: Blob }> = [];
  for (const a of f.steps ?? []) {
    const shot = a.screenshot?.dataUrl ? decodeDataUrl(a.screenshot.dataUrl) : null;
    if (shot) out.push({ name: `step-${a.flow?.step ?? 0}.${shot.ext}`, blob: new Blob([shot.bytes as BlobPart], { type: shot.type }) });
  }
  // Compact when it carries a replay: its events are most of the file.
  out.push({ name: 'flow.json', blob: new Blob([JSON.stringify(flowJson(f), null, f.replay ? undefined : 2)], { type: 'application/json' }) });
  if (f.replay) out.push({ name: FLOW_REPLAY_FILE, blob: f.replay.html });
  return out;
}

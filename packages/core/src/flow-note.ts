// A recorded flow sent to an agent (Claude Code) as one annotation: what the developer
// wrote, the numbered steps (sent as their own annotations), the problems logged while
// recording, and where the video was saved. Trackers file flows as issues instead (issue.ts).

import { clock, flowEventLine, flowStepLine, FLOW_EVENTS_IN_DESCRIPTION, ISSUE_TITLE_MAX, problemSummary, truncate } from './issue.js';
import type { Annotation, FlowCounts, FlowEvent } from './types.js';

export interface FlowNoteInput {
  /** The recording's ID. */
  id: string;
  title: string;
  description: string;
  /** Where the recording started. */
  page: { url: string; title: string };
  startedAt: string;
  durationMs?: number;
  /** Video size in pixels. */
  size: { width: number; height: number };
  env?: string;
  /** Notes added while recording, in step order. */
  steps?: Annotation[];
  events?: FlowEvent[];
  counts?: FlowCounts;
  /** Where the video was saved, relative to the project, when it was. */
  video?: string;
  /** Recorded with "Video + replay": where flow.json with the DOM events was saved, relative to the project. */
  replay?: string;
}

/** What `extensions.flow` holds on a flow's annotation. */
export interface FlowNoteData {
  recording: string;
  startedAt: string;
  durationMs?: number;
  size: { width: number; height: number };
  env?: string;
  video?: string;
  /** flow.json with the replay's DOM events, relative to the project: read it with the inspect_flow tool. */
  replay?: string;
  /** The steps' annotation IDs, in order. */
  steps: string[];
  counts?: FlowCounts;
  events: FlowEvent[];
}

/** The ID of a flow's annotation: one per recording, so sending again doesn't add a second. */
export const flowNoteId = (recording: string) => `flow-${recording}`;

/** The recorded flow this annotation is, or undefined for an ordinary note. */
export function flowNoteData(a: Annotation): FlowNoteData | undefined {
  const f = a.extensions?.flow as FlowNoteData | undefined;
  return f && typeof f === 'object' && typeof f.recording === 'string' ? f : undefined;
}

function flowText(f: FlowNoteInput): string {
  let path = f.page.url;
  try { path = new URL(f.page.url).pathname; } catch { /* keep as is */ }
  const lines = [truncate(f.title.trim() || `Recorded flow on ${path}`, ISSUE_TITLE_MAX)];
  if (f.description.trim()) lines.push('', f.description.trim());
  lines.push('', `Recorded flow${f.durationMs !== undefined ? `, ${clock(f.durationMs)} long` : ''}, starting on ${f.page.title ? `${f.page.title} – ` : ''}${f.page.url}${f.env ? ` (${f.env})` : ''}.`);
  const steps = f.steps ?? [];
  if (steps.length) {
    lines.push('', 'Steps: notes the developer added while recording. Each is its own annotation, with its element and source:');
    for (const a of steps) lines.push(`${a.flow?.step ?? '?'}. ${flowStepLine(a).replace(/ \(step-\d+ screenshot\)$/, '')} (annotation ${a.id})`);
  }
  const summary = problemSummary(f.counts);
  if (summary) {
    const events = f.events ?? [];
    lines.push('', `Problems on the page while recording: ${summary}`, ...events.slice(0, FLOW_EVENTS_IN_DESCRIPTION).map(flowEventLine));
    const more = events.length - FLOW_EVENTS_IN_DESCRIPTION;
    if (more > 0) lines.push(`${more} more in this annotation's extensions.flow.events.`);
  }
  if (f.replay) {
    lines.push('', `Replay: ${f.replay} has the page's DOM events, recorded with the video (inputs masked). Read it before the video: the inspect_flow tool with this annotation's ID lists what was clicked and what changed on the page after each click, and with a step number returns the page's HTML at that step.`);
  }
  if (f.video) {
    lines.push('', `Video: ${f.video} (${f.size.width}×${f.size.height}). To see a moment, extract a frame, e.g. \`ffmpeg -ss 0:05 -i ${f.video} -frames:v 1 frame.png\`.`);
  }
  return lines.join('\n');
}

/** The annotation an agent gets for a recorded flow. Its target is the whole viewport, with no elements. */
export function flowNote(f: FlowNoteInput): Annotation {
  const data: FlowNoteData = {
    recording: f.id,
    startedAt: f.startedAt,
    ...(f.durationMs !== undefined ? { durationMs: f.durationMs } : {}),
    size: f.size,
    ...(f.env ? { env: f.env } : {}),
    ...(f.video ? { video: f.video } : {}),
    ...(f.replay ? { replay: f.replay } : {}),
    steps: (f.steps ?? []).map((a) => a.id),
    ...(f.counts ? { counts: f.counts } : {}),
    events: f.events ?? [],
  };
  const first = f.steps?.[0]?.page;
  return {
    schemaVersion: 1,
    id: flowNoteId(f.id),
    createdAt: new Date().toISOString(),
    comment: flowText(f),
    status: 'pending',
    page: {
      url: f.page.url,
      title: f.page.title,
      viewport: first?.viewport ?? { width: f.size.width, height: f.size.height, dpr: 1 },
      colorScheme: first?.colorScheme ?? 'light',
    },
    target: { kind: 'area', rect: { x: 0, y: 0, width: first?.viewport.width ?? f.size.width, height: first?.viewport.height ?? f.size.height }, elements: [] },
    extensions: { flow: data },
  };
}

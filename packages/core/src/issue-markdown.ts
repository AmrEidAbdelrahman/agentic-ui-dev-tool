// Issue bodies in Markdown, for trackers whose descriptions are Markdown (GitHub, GitLab,
// Linear). Page text always sits in code spans, so it can't mention anyone, link another
// issue or become HTML or emphasis.

import {
  AGENT_CONTEXT_TITLE, batchHeading, batchJson, flowSections, issueDetails, noteForIssue, notesFromJson, truncate,
  type FlowIssue,
} from './issue.js';
import { noteLead } from './report.js';
import type { Annotation } from './types.js';

/** Inline code longer than any backtick run inside it. */
export function mdCode(s: string): string {
  const flat = s.replace(/\r?\n/g, ' ');
  const longest = Math.max(0, ...(flat.match(/`+/g) ?? []).map((m) => m.length));
  const fence = '`'.repeat(longest + 1);
  const pad = flat.startsWith('`') || flat.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${flat}${pad}${fence}`;
}

/** Core's detail lines as a list, the label in bold and every value in code. */
export function mdDetails(md: string): string {
  return md.split('\n').filter((l) => l.trim()).map((line) => {
    const bullet = /^- (.*)$/.exec(line);
    if (bullet) return `  - ${mdCode(bullet[1]!)}`;
    if (/^Details:$|^Steps:$|^Follow-ups/.test(line)) return `- **${line.replace(/:$/, '')}:**`;
    const kv = /^([A-Z][\w ]{0,24}): (.*)$/.exec(line);
    if (kv) return `- **${kv[1]}:** ${mdCode(kv[2]!)}`;
    return `- ${mdCode(line)}`;
  }).join('\n');
}

/** A fenced block longer than any backtick run inside it. */
export function mdFence(lang: string, text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((m) => m.length));
  const f = '`'.repeat(longest + 1);
  return `${f}${lang}\n${text}\n${f}`;
}

/** The notes in a Markdown description's fenced JSON blocks. */
export function notesFromMarkdown(body: string | null | undefined): Annotation[] {
  const out: Annotation[] = [];
  for (const m of (body ?? '').matchAll(/(`{3,})json\r?\n([\s\S]*?)\r?\n\1/g)) out.push(...notesFromJson(m[2]!));
  return out;
}

export interface MarkdownBodyOptions {
  /** The tracker's longest description, in characters. */
  max: number;
  /** Markdown for each note's screenshot (same order as the batch), e.g. `![screenshot](url)`. */
  shots?: Array<string | undefined>;
  /** A line after the notes, e.g. GitHub's "No screenshot" or a link to annotation.json. */
  note?: string;
  /** How the JSON is wrapped: a collapsed `<details>` block (GitHub, GitLab) or a heading (Linear, which shows HTML as text). */
  wrap: 'details' | 'heading';
  /** Said instead of the JSON when even the smallest form doesn't fit. */
  tooLarge: string;
}

/**
 * The images a Markdown description shows (its uploaded screenshots), in order, so a
 * rewritten description keeps them without uploading again. Images inside code are skipped.
 */
export function imagesIn(markdown: string | null | undefined): string[] {
  const text = (markdown ?? '').replace(/```[\s\S]*?```/g, '');
  return [...text.matchAll(/!\[[^\]\n]*\]\([^)\s]+\)/g)].map((m) => m[0]);
}

/** Comment, details and screenshot per note, then the annotation JSON, shrunk to fit `max`. */
export function markdownBody(batch: Annotation[], o: MarkdownBodyOptions): string {
  const build = (json: string | null): string => {
    const parts: string[] = [];
    if (batch.length === 1) {
      const a = batch[0]!;
      parts.push(noteLead(a), mdDetails(issueDetails(a)));
      if (o.shots?.[0]) parts.push(o.shots[0]);
    } else {
      batch.forEach((a, i) => {
        parts.push(`### ${batchHeading(a, i)}`, noteLead(a), mdDetails(issueDetails(a, i + 1).split('\n').slice(1).join('\n')));
        if (o.shots?.[i]) parts.push(o.shots[i]!);
      });
    }
    if (o.note) parts.push(o.note);
    if (json === null) parts.push(`**${AGENT_CONTEXT_TITLE}:** ${o.tooLarge}`);
    else if (o.wrap === 'details') parts.push(`<details>\n<summary>${AGENT_CONTEXT_TITLE}</summary>\n\n${mdFence('json', json)}\n\n</details>`);
    else parts.push(`### ${AGENT_CONTEXT_TITLE}`, mdFence('json', json));
    return parts.join('\n\n');
  };
  const one = (x: Annotation[]) => JSON.stringify(x.length === 1 ? x[0] : x, null, 2);
  // Full, then without styles, then only what a pin needs (no screenshot, details or extensions).
  for (const json of [JSON.stringify(batchJson(batch), null, 2), JSON.stringify(batchJson(batch, true), null, 2), one(batch.map(noteForIssue))]) {
    const b = build(json);
    if (b.length <= o.max) return b;
  }
  return build(null);
}

/** A recorded flow's description in Markdown: the user's text, the video, steps, problems and what was recorded. */
export function flowMarkdown(f: FlowIssue, o: { max: number; video?: string; files?: string[] }): string {
  const { text, steps, problems, facts } = flowSections(f);
  const list = (lines: string[], numbered = false) => lines.map((l, i) => `${numbered ? `${i + 1}.` : '-'} ${mdCode(l)}`).join('\n');
  return truncate([
    text ? truncate(text, Math.floor(o.max / 4)) : '',
    o.video ?? '',
    steps.length ? `### Steps\n\n${list(steps, true)}` : '',
    problems ? `### ${problems.heading}\n\n${list(problems.lines)}${problems.more ? `\n\n${problems.more}` : ''}` : '',
    `### Recorded flow\n\n${list(facts)}`,
    o.files?.length ? o.files.join('\n\n') : '',
  ].filter(Boolean).join('\n\n'), o.max);
}

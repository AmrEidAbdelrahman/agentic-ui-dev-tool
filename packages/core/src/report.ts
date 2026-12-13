// A note's ticket fields (Expected, Actual, Steps, Severity), the team's rules for them,
// and Improve: the prompt every model gets and how its answer is read back. The model
// only suggests; the tester confirms before anything is kept.

import { annotationToMarkdown } from './markdown.js';
import type { Annotation, NoteReport } from './types.js';

export type ReportSection = 'expected' | 'actual' | 'steps' | 'severity';

export interface SeverityRule {
  /** The team's name, e.g. "Critical". */
  name: string;
  /** In the team's own words, e.g. "Blocks checkout or loses data." */
  definition: string;
  /** The value in each tracker, by connector name, e.g. { jira: 'Highest', 'azure-devops': '1 - Critical', linear: '1', clickup: '1' }. */
  trackers?: Record<string, string>;
}

/** The team's rules for tickets. Shared in team presets. */
export interface TeamRules {
  /** Most severe first. */
  severities: SeverityRule[];
  types: string[];
  /**
   * The title, with {summary}, {component}, {page}, {severity} and {type} filled in.
   * Default "{summary}".
   */
  titleFormat?: string;
  /** Sections a note must have before it can be saved. */
  required?: ReportSection[];
  /** The ticket language, e.g. "English". Empty: the language the tester writes in. */
  language?: string;
  /** Every new note gets a draft; the tester still confirms it. */
  improveEvery?: boolean;
}

export const DEFAULT_RULES: TeamRules = {
  severities: [
    { name: 'Critical', definition: 'Blocks a main task (sign-in, checkout, saving) or loses data, with no workaround.', trackers: { jira: 'Highest', 'azure-devops': '1 - Critical', linear: '1', github: 'severity: critical', gitlab: 'severity::critical', clickup: '1' } },
    { name: 'High', definition: 'A feature is broken or wrong, but there is a workaround.', trackers: { jira: 'High', 'azure-devops': '2 - High', linear: '2', github: 'severity: high', gitlab: 'severity::high', clickup: '2' } },
    { name: 'Minor', definition: 'Works, but looks or reads wrong: layout, spacing, wording.', trackers: { jira: 'Medium', 'azure-devops': '3 - Medium', linear: '3', github: 'severity: minor', gitlab: 'severity::minor', clickup: '3' } },
    { name: 'Trivial', definition: 'Polish that few people would notice.', trackers: { jira: 'Low', 'azure-devops': '4 - Low', linear: '4', github: 'severity: trivial', gitlab: 'severity::trivial', clickup: '4' } },
  ],
  types: ['Visual', 'Functional', 'Content', 'Accessibility', 'Performance'],
  titleFormat: '{summary}',
  required: [],
  language: '',
  improveEvery: false,
};

/** Rules read from storage or a preset file, with anything missing or malformed taken from the defaults. */
export function normalizeRules(v: unknown): TeamRules {
  const r = (v && typeof v === 'object' ? v : {}) as Partial<TeamRules>;
  const str = (x: unknown) => (typeof x === 'string' ? x : '');
  const severities = Array.isArray(r.severities)
    ? r.severities
      .filter((s): s is SeverityRule => !!s && typeof s === 'object' && typeof s.name === 'string' && s.name.trim() !== '')
      .map((s) => ({
        name: s.name.trim(),
        definition: str(s.definition),
        ...(s.trackers && typeof s.trackers === 'object'
          ? { trackers: Object.fromEntries(Object.entries(s.trackers).filter(([, t]) => typeof t === 'string' && t.trim()).map(([k, t]) => [k, (t as string).trim()])) }
          : {}),
      }))
    : DEFAULT_RULES.severities;
  const types = Array.isArray(r.types) ? r.types.filter((t): t is string => typeof t === 'string' && t.trim() !== '').map((t) => t.trim()) : DEFAULT_RULES.types;
  const sections: ReportSection[] = ['expected', 'actual', 'steps', 'severity'];
  return {
    severities: severities.length ? severities : DEFAULT_RULES.severities,
    types: types.length ? types : DEFAULT_RULES.types,
    titleFormat: str(r.titleFormat).trim() || '{summary}',
    required: Array.isArray(r.required) ? r.required.filter((s): s is ReportSection => sections.includes(s as ReportSection)) : [],
    language: str(r.language).trim(),
    improveEvery: r.improveEvery === true,
  };
}

const SECTION_LABEL: Record<ReportSection, string> = { expected: 'Expected', actual: 'Actual', steps: 'Steps', severity: 'Severity' };

/** Required sections the report leaves empty, by label, e.g. ["Expected", "Actual"]. */
export function missingSections(report: NoteReport | undefined, rules: Pick<TeamRules, 'required'>): string[] {
  return (rules.required ?? []).filter((s) => {
    const v = report?.[s];
    return Array.isArray(v) ? v.length === 0 : !String(v ?? '').trim();
  }).map((s) => SECTION_LABEL[s]);
}

/** True when the report has nothing in it worth keeping. */
export function emptyReport(r: NoteReport | undefined): boolean {
  if (!r) return true;
  return !r.title?.trim() && !r.summary?.trim() && !r.expected?.trim() && !r.actual?.trim() && !r.steps?.length && !r.severity && !r.type;
}

function componentOf(a: Annotation): string {
  const t = a.target;
  const el = t.kind === 'text' ? t.element : t.elements[0];
  return el?.component?.name ?? (el?.anchors.text ? `"${el.anchors.text.slice(0, 40)}"` : el ? `<${el.tag}>` : '');
}

/**
 * The report with the team's rules applied: the title format, the severity's tracker
 * values, and the severity spelled as the team spells it. Empty fields are dropped.
 */
export function applyRules(a: Annotation, report: NoteReport, rules: TeamRules, o: { formatTitle?: boolean } = {}): NoteReport {
  const r: NoteReport = { ...report };
  const sev = r.severity ? rules.severities.find((s) => s.name.toLowerCase() === r.severity!.trim().toLowerCase()) : undefined;
  if (r.severity && !sev) { delete r.severity; delete r.severityReason; }
  if (sev) { r.severity = sev.name; if (sev.trackers && Object.keys(sev.trackers).length) r.trackers = { ...sev.trackers }; else delete r.trackers; }
  else delete r.trackers;
  if (r.type) r.type = rules.types.find((t) => t.toLowerCase() === r.type!.trim().toLowerCase()) ?? r.type.trim();
  // A model's title gets the team's format; a title the tester typed is kept as typed.
  const summary = (r.title ?? (o.formatTitle === false ? '' : r.summary) ?? '').trim();
  if (o.formatTitle === false) { /* keep r.title */ } else if (summary && rules.titleFormat && rules.titleFormat !== '{summary}') {
    let path = a.page.route ?? '';
    if (!path) { try { path = new URL(a.page.url).pathname; } catch { /* none */ } }
    const filled = rules.titleFormat
      .replace(/\{summary\}/g, summary)
      .replace(/\{component\}/g, componentOf(a))
      .replace(/\{page\}/g, path)
      .replace(/\{severity\}/g, r.severity ?? '')
      .replace(/\{type\}/g, r.type ?? '')
      // Placeholders that came out empty leave stray separators behind.
      .replace(/\[\s*\]|\(\s*\)/g, '').replace(/\s{2,}/g, ' ').replace(/^[\s:·|-]+|[\s:·|-]+$/g, '');
    if (filled) r.title = filled;
  } else if (summary) r.title = summary;
  for (const k of ['title', 'summary', 'expected', 'actual', 'severityReason', 'type', 'language'] as const) {
    if (typeof r[k] === 'string' && !r[k]!.trim()) delete r[k];
  }
  if (r.steps) { r.steps = r.steps.map((s) => s.trim()).filter(Boolean); if (!r.steps.length) delete r.steps; }
  return r;
}

/** "Minor · Visual", or ''. */
export function severityLabel(r: NoteReport | undefined): string {
  return [r?.severity, r?.type].filter(Boolean).join(' · ');
}

/**
 * The report as plain "Label: value" lines, for issue descriptions and agents. Steps are
 * "- 1. …" lines under "Steps:", like the details list.
 */
export function reportLines(r: NoteReport | undefined): string[] {
  if (!r) return [];
  const flat = (s: string) => s.replace(/\s*\n\s*/g, ' ').trim();
  const out: string[] = [];
  if (r.expected) out.push(`Expected: ${flat(r.expected)}`);
  if (r.actual) out.push(`Actual: ${flat(r.actual)}`);
  if (r.steps?.length) out.push('Steps:', ...r.steps.map((s, i) => `- ${i + 1}. ${flat(s)}`));
  const sev = severityLabel(r);
  if (sev) out.push(`Severity: ${sev}${r.severityReason ? ` (${flat(r.severityReason)})` : ''}`);
  if (r.clarified) out.push(`Clarified: ${flat(r.clarified.question)} ${flat(r.clarified.answer)}`);
  return out;
}

/** The first paragraph of a ticket: the report's summary (in the ticket language), else the tester's comment. */
export function noteLead(a: Annotation): string {
  return a.report?.summary?.trim() || a.comment;
}

// ---- Improve: the model's prompt and answer ----

/** What the model answers: a draft, or one question when the note is ambiguous. */
export interface ImproveDraft {
  question?: string;
  /** Two to four short answers the tester can tap. */
  options?: string[];
  report?: NoteReport;
}

/** The JSON the model must answer with, as a JSON Schema (for providers with structured output). */
export const IMPROVE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['question', 'options', 'title', 'summary', 'expected', 'actual', 'steps', 'severity', 'severityReason', 'type'],
  properties: {
    question: { type: 'string', description: 'One clarifying question, only when the note is ambiguous; else empty.' },
    options: { type: 'array', items: { type: 'string' }, description: 'Two to four short answers to the question; empty when there is no question.' },
    title: { type: 'string' },
    summary: { type: 'string' },
    expected: { type: 'string' },
    actual: { type: 'string' },
    steps: { type: 'array', items: { type: 'string' } },
    severity: { type: 'string' },
    severityReason: { type: 'string' },
    type: { type: 'string' },
  },
} as const;

export interface ImproveContext {
  rules: TeamRules;
  /** The comments of the earlier steps, when the note is a step of a recorded flow. */
  flowSteps?: string[];
  /** The tester's answer to the model's question. */
  clarified?: { question: string; answer: string };
  /** Ask no question this time (the tester already answered one). */
  noQuestion?: boolean;
}

/** The system prompt: what to write, the team's severities, and the JSON to answer with. */
export function improveSystem(ctx: ImproveContext): string {
  const r = ctx.rules;
  const lang = r.language ? `Write every field in ${r.language}, whatever language the tester wrote in.` : 'Write every field in the language the tester wrote in.';
  return [
    'You turn a software tester\'s short note about a web page into a clear bug ticket.',
    'The tester clicked an element and typed a comment. You also get what the page showed: the element, its styles, the page, errors and failed requests, and sometimes a screenshot of the element.',
    'Use that evidence: a vague note next to a failed request or an error is about that failure. Never invent facts that neither the note nor the evidence supports; leave a field empty instead.',
    '',
    'Fields:',
    '- title: under 80 characters, specific: what is wrong and where. No "[UI]" prefix, no trailing period.',
    '- summary: one sentence for the top of the ticket.',
    '- expected: what should happen, from the tester\'s words. Empty if unclear.',
    '- actual: what happens now, from the evidence and the note.',
    '- steps: steps to reproduce, without numbers. Use the flow steps when given; else the page and the element. Empty if unknown.',
    `- severity: exactly one of: ${r.severities.map((s) => s.name).join(', ')}.`,
    '- severityReason: one short line on why that severity.',
    `- type: one of: ${r.types.join(', ')}.`,
    '',
    'Severities, in the team\'s words:',
    ...r.severities.map((s) => `- ${s.name}: ${s.definition || '(no definition)'}`),
    '',
    lang,
    ctx.noQuestion
      ? 'Do not ask a question: leave question empty and options empty.'
      : 'If, and only if, the note is ambiguous in a way that changes the fix (for example "full width on all screens, or only on mobile?"), put one short question in question and two to four short answers in options, and still fill in your best draft. Otherwise leave question and options empty.',
    '',
    'Answer with JSON only, no prose and no code fence, with exactly these keys: question, options, title, summary, expected, actual, steps, severity, severityReason, type.',
  ].join('\n');
}

const MAX_STYLES = 30;

/** The user message: the note and its context, as text (the screenshot goes alongside, as an image). */
export function improveUser(a: Annotation, ctx: ImproveContext): string {
  const note = structuredClone(a);
  delete note.screenshot;
  delete note.moreScreenshots;
  delete note.report;
  // The note as agents see it: element, component, page, details (errors, requests).
  const md = annotationToMarkdown(note, 1).split('\n').filter((l) => !l.startsWith('ID: ') && !l.startsWith('### '));
  const t = a.target;
  const el = t.kind === 'text' ? t.element : t.elements[0];
  const styles = el?.styles ? Object.entries(el.styles).slice(0, MAX_STYLES).map(([k, v]) => `${k}: ${v}`).join('; ') : '';
  return [
    `Tester's note: ${a.comment}`,
    '',
    'Context:',
    ...md.filter((l) => !l.startsWith('Comment: ')),
    `Page title: ${a.page.title}`,
    ...(el?.rect ? [`Element size: ${Math.round(el.rect.width)}×${Math.round(el.rect.height)} px`] : []),
    ...(styles ? [`Element styles: ${styles}`] : []),
    ...(ctx.flowSteps?.length ? ['Earlier steps in this recorded flow:', ...ctx.flowSteps.map((s, i) => `${i + 1}. ${s}`)] : []),
    ...(ctx.clarified ? ['', `You asked: ${ctx.clarified.question}`, `The tester answered: ${ctx.clarified.answer}`] : []),
  ].join('\n');
}

/** The first JSON object in a model's answer, tolerating a code fence or words around it. */
function firstJsonObject(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(t); } catch { /* look inside */ }
  const start = t.indexOf('{');
  if (start < 0) throw new Error('The model didn\'t answer with JSON.');
  // Scan for the matching brace, skipping strings.
  let depth = 0; let inStr = false; let esc = false;
  for (let i = start; i < t.length; i++) {
    const c = t[i]!;
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return JSON.parse(t.slice(start, i + 1));
  }
  throw new Error('The model\'s answer was cut off.');
}

/** Reads the model's answer into a draft with the team's rules applied. Throws when it isn't usable. */
export function parseImprove(text: string, a: Annotation, ctx: ImproveContext, by: string): ImproveDraft {
  const v = firstJsonObject(text) as Record<string, unknown>;
  if (!v || typeof v !== 'object') throw new Error('The model didn\'t answer with JSON.');
  const s = (k: string) => (typeof v[k] === 'string' ? (v[k] as string).trim() : '');
  const list = (k: string) => (Array.isArray(v[k]) ? (v[k] as unknown[]).filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim().replace(/^\d+[.)]\s*/, '')) : []);
  const report: NoteReport = {
    title: s('title').replace(/^\[UI\]\s*/i, '').replace(/\.$/, '').slice(0, 200),
    summary: s('summary'),
    expected: s('expected'),
    actual: s('actual'),
    steps: list('steps').slice(0, 15),
    severity: s('severity'),
    severityReason: s('severityReason'),
    type: s('type'),
    ...(ctx.rules.language ? { language: ctx.rules.language } : {}),
    by,
    ...(ctx.clarified ? { clarified: ctx.clarified } : {}),
  };
  const draft: ImproveDraft = { report: applyRules(a, report, ctx.rules) };
  const question = ctx.noQuestion ? '' : s('question');
  if (question) {
    draft.question = question;
    draft.options = list('options').slice(0, 4);
  }
  if (emptyReport(draft.report) && !draft.question) throw new Error('The model left the draft empty.');
  return draft;
}

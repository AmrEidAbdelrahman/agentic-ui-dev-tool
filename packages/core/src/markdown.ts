import { filedLinks } from './config.js';
import { detailLines } from './details.js';
import { reportLines } from './report.js';
import type { Annotation, ElementInfo, SourceLocation } from './types.js';

function loc(s: SourceLocation): string {
  return [s.file, s.line, s.line !== undefined ? s.column : undefined].filter((p) => p !== undefined).join(':');
}

function describe(el: ElementInfo): string {
  const text = el.anchors.text ? `"${truncate(el.anchors.text, 40)}" ` : '';
  const what = `${text}${el.tag}`;
  return el.component ? `${el.component.name}: ${what}` : what;
}

function clockOf(ms: number): string {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

function elementLines(el: ElementInfo): string[] {
  const lines = [`Element: ${el.shadowHost ? `${el.shadowHost} >>> ` : ''}${el.selector}`];
  const c = el.component;
  if (c) {
    if (c.hierarchy.length > 0) lines.push(`Component: ${c.hierarchy.join(' > ')}`);
    if (c.callSite) lines.push(`Call site: ${loc(c.callSite)}`);
    if (c.source) lines.push(`Component source: ${loc(c.source)}`);
    if (c.environment === 'server') lines.push(`Note: ${c.name} is a React Server Component.`);
  }
  if (!c?.source && !c?.callSite) {
    const a = el.anchors;
    const hints = [
      a.testId && `data-testid="${a.testId}"`,
      a.ariaLabel && `aria-label="${a.ariaLabel}"`,
      a.text && `text "${truncate(a.text, 60)}"`,
      a.classNames?.length && `classes ${a.classNames.join(' ')}`,
    ].filter(Boolean);
    if (hints.length > 0) lines.push(`Search for: ${hints.join(', ')}`);
  }
  return lines;
}

function title(a: Annotation): string {
  if (a.extensions?.flow) return 'Recorded flow';
  const t = a.target;
  switch (t.kind) {
    case 'element':
      return t.elements.length === 1 && t.elements[0]
        ? describe(t.elements[0])
        : `${t.elements.length} elements`;
    case 'text':
      return `Text "${truncate(t.text, 40)}"${t.element.component ? ` in ${t.element.component.name}` : ''}`;
    case 'area':
      return `Area with ${t.elements.length + (t.omitted ?? 0)} elements`;
  }
}

function ticketLine(a: Annotation, key: string): string {
  const url = filedLinks(a)[String(a.extensions?.pickedFrom ?? '')];
  return `Ticket: ${key}${url ? ` (${url})` : ''}`;
}

export function annotationToMarkdown(a: Annotation, index: number): string {
  const p = a.page;
  const lines = [
    `### ${index}. ${title(a)}`,
    `ID: ${a.id}`,
    `Comment: ${a.comment}`,
    // A teammate's tracker issue the user picked and sent on: the agent can read or update it.
    ...(typeof a.extensions?.picked === 'string' ? [ticketLine(a, a.extensions.picked)] : []),
    // The ticket fields the tester confirmed (Improve or the form), after their own words.
    ...(a.report?.summary ? [`Summary: ${a.report.summary}`] : []),
    ...reportLines(a.report),
    `Page: ${p.url}${p.route ? ` (route ${p.route})` : ''} (${p.viewport.width}x${p.viewport.height})`,
  ];
  const t = a.target;
  if (t.kind === 'text') {
    lines.push(`Selected text: "${t.text}"`, ...elementLines(t.element));
  } else {
    if (t.kind === 'area' && !a.extensions?.flow) {
      const r = t.rect;
      lines.push(`Area: ${Math.round(r.width)}x${Math.round(r.height)} at ${Math.round(r.x)},${Math.round(r.y)}`);
    }
    const multi = t.elements.length > 1;
    t.elements.forEach((el, i) => {
      if (multi) lines.push('', `${i + 1}) ${describe(el)}`);
      lines.push(...elementLines(el));
    });
    if (t.kind === 'area' && t.omitted) lines.push(`(${t.omitted} more elements not listed)`);
  }
  // A step of a recorded flow: the flow's annotation has the developer's description and the page's errors.
  if (a.flow) lines.push(`Flow step: ${a.flow.step} of recorded flow flow-${a.flow.id}, ${clockOf(a.flow.t)} into the recording`);
  const details = detailLines(a.details);
  if (details.length) lines.push('Details:', ...details.map((l) => `- ${l}`));
  // The conversation since it was sent: the developer's last follow-up is what to act on now.
  if (a.thread?.length) {
    lines.push('Follow-ups (oldest first):', ...a.thread.map((m) => `- ${m.from === 'developer' ? 'Developer' : 'You'}: ${m.text.replace(/\s*\n\s*/g, ' ')}`));
  }
  return lines.join('\n');
}

/** The shared formatter every handler uses, so all destinations get the same text. */
export function toMarkdown(batch: Annotation[]): string {
  const header = `## UI annotations (${batch.length})`;
  return [header, ...batch.map((a, i) => annotationToMarkdown(a, i + 1))].join('\n\n') + '\n';
}

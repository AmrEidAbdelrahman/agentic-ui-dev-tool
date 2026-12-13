// Export formats for people who aren't developers: a spreadsheet, a web page, Markdown
// and JSON (the PDF is in pdf.ts). Pure functions, so they are unit tested without a browser.

import { detailLines, filedLinks, type Annotation, type ElementInfo } from '@agentic-ui/core';
import { CONNECTORS } from '../connectors/index.js';
import { zip, type ZipEntry } from './zip.js';

export interface ExportSite { origin: string; env?: string; notes: Annotation[] }

export type ExportFormat = 'pdf' | 'csv' | 'html' | 'md' | 'json';

/** One comment, flattened for any format. */
export interface Row {
  n: number;
  site: string;
  env: string;
  url: string;
  pageTitle: string;
  element: string;
  component: string;
  source: string;
  comment: string;
  status: string;
  sentTo: string;
  links: string[];
  /** Connector details ("Assignee: Ada") and the note's chosen details ("Browser: Chrome 142 on macOS 15"). */
  details: string[];
  created: string;
  /** Path inside the zip, when the note has a screenshot. */
  shotFile?: string;
  shot?: { bytes: Uint8Array; dataUrl: string; ext: string };
}

function primary(a: Annotation): ElementInfo | undefined {
  return a.target.kind === 'text' ? a.target.element : a.target.elements[0];
}

/** What the comment is on, in words: a component, an element and its text, or an area. */
export function describeTarget(a: Annotation): string {
  const el = primary(a);
  if (!el) return a.target.kind === 'area' ? 'Area of the page' : 'Page';
  const what = el.component?.name ?? `<${el.tag}>`;
  const text = el.anchors.text ? ` "${el.anchors.text.slice(0, 60)}"` : '';
  const more = a.target.kind === 'area' && a.target.elements.length > 1 ? ` and ${a.target.elements.length - 1} more` : '';
  return `${what}${text}${more}`;
}

export function decodeDataUrl(dataUrl: string): { bytes: Uint8Array; ext: string } | null {
  const m = /^data:image\/(png|jpeg|webp);base64,(.*)$/.exec(dataUrl);
  if (!m) return null;
  const bin = atob(m[2]!);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, ext: m[1] === 'jpeg' ? 'jpg' : m[1]! };
}

const hostOf = (origin: string) => origin.replace(/^https?:\/\//, '').replace(/[^a-z0-9.-]+/gi, '-');

export function rows(sites: ExportSite[]): Row[] {
  const out: Row[] = [];
  let n = 0;
  for (const s of sites) {
    for (const a of s.notes) {
      n++;
      const el = primary(a);
      const src = el?.component?.source;
      const shot = a.screenshot?.dataUrl ? decodeDataUrl(a.screenshot.dataUrl) : null;
      out.push({
        n,
        site: s.origin,
        env: s.env ?? a.build?.env ?? '',
        url: a.page.url,
        pageTitle: a.page.title,
        element: describeTarget(a),
        component: el?.component?.hierarchy?.join(' > ') ?? el?.component?.name ?? '',
        source: src ? `${src.file}${src.line ? `:${src.line}` : ''}` : '',
        comment: a.comment,
        status: a.status,
        sentTo: (a.sentTo ?? []).join(', '),
        links: Object.values(filedLinks(a)),
        details: [...CONNECTORS.flatMap((c) => c.describe?.(a).info ?? []), ...detailLines(a.details)],
        created: a.createdAt,
        ...(shot ? { shotFile: `screenshots/${String(n).padStart(3, '0')}-${hostOf(s.origin)}.${shot.ext}`, shot: { ...shot, dataUrl: a.screenshot!.dataUrl } } : {}),
      });
    }
  }
  return out;
}

// ---- Spreadsheet ----

/** A cell, quoted as needed. Cells a spreadsheet would run as a formula start with a quote instead. */
export function csvCell(v: string): string {
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(list: Row[]): string {
  const head = ['#', 'Site', 'Environment', 'Page', 'Page title', 'Element', 'Component', 'Source', 'Comment', 'Status', 'Sent to', 'Links', 'Details', 'Created', 'Screenshot'];
  const lines = [head, ...list.map((r) => [
    String(r.n), r.site, r.env, r.url, r.pageTitle, r.element, r.component, r.source, r.comment,
    r.status, r.sentTo, r.links.join(' '), r.details.join('; '), r.created, r.shotFile ?? '',
  ])];
  // The byte order mark makes Excel read UTF-8 (accents, Arabic, emoji) correctly.
  return `﻿${lines.map((l) => l.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

// ---- Markdown ----

export function toMarkdown(list: Row[], when: Date): string {
  const out = [`# Comments`, '', `Exported ${when.toLocaleString()} · ${list.length} comment${list.length === 1 ? '' : 's'}`, ''];
  let site = '';
  for (const r of list) {
    if (r.site !== site) { site = r.site; out.push(`## ${r.site}${r.env ? ` (${r.env})` : ''}`, ''); }
    out.push(`### ${r.n}. ${r.comment.split('\n')[0]!.slice(0, 80)}`, '');
    out.push(...r.comment.split('\n').map((l) => `> ${l}`), '');
    out.push(`- **Page:** [${r.pageTitle || r.url}](${r.url})`, `- **On:** ${r.element}`);
    if (r.component) out.push(`- **Component:** ${r.component}${r.source ? ` (\`${r.source}\`)` : ''}`);
    out.push(`- **Status:** ${r.status}${r.links.length ? ` · ${r.links.join(' ')}` : ''}`);
    for (const d of r.details) out.push(`- ${d}`);
    out.push(`- **Created:** ${r.created}`, '');
    if (r.shotFile) out.push(`![Screenshot of comment ${r.n}](${r.shotFile})`, '');
  }
  return out.join('\n');
}

// ---- JSON ----

export function toJson(sites: ExportSite[], list: Row[], when: Date): string {
  let i = 0;
  return JSON.stringify({
    format: 'agentic-ui-export',
    version: 1,
    exportedAt: when.toISOString(),
    sites: sites.map((s) => ({
      origin: s.origin,
      ...(s.env ? { env: s.env } : {}),
      notes: s.notes.map((a) => {
        const file = list[i++]!.shotFile;
        // The image is a file in the zip, not a data URL in the JSON.
        const { screenshot, ...rest } = a;
        return { ...rest, ...(screenshot ? { screenshot: { rect: screenshot.rect, ...(file ? { file } : {}) } } : {}) };
      }),
    })),
  }, null, 2);
}

// ---- Web page ----

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
/** Links in the page only for http(s), never javascript: or data:. */
const safeUrl = (u: string) => (/^https?:\/\//i.test(u) ? esc(u) : '#');

export function toHtml(list: Row[], when: Date): string {
  let site = '';
  const body: string[] = [];
  for (const r of list) {
    if (r.site !== site) {
      site = r.site;
      body.push(`<h2>${esc(r.site)}${r.env ? ` <span class="env">${esc(r.env)}</span>` : ''}</h2>`);
    }
    body.push(`<article>
  <div class="num">${r.n}</div>
  <div class="body">
    <p class="comment" dir="auto">${esc(r.comment)}</p>
    <dl>
      <dt>Page</dt><dd><a href="${safeUrl(r.url)}">${esc(r.pageTitle || r.url)}</a> <span class="muted">${esc(r.url)}</span></dd>
      <dt>On</dt><dd>${esc(r.element)}</dd>
      ${r.component ? `<dt>Component</dt><dd>${esc(r.component)}${r.source ? ` <code>${esc(r.source)}</code>` : ''}</dd>` : ''}
      <dt>Status</dt><dd>${esc(r.status)}${r.links.map((l) => ` <a href="${safeUrl(l)}">${esc(l)}</a>`).join('')}</dd>
      ${r.details.map((d) => `<dt></dt><dd>${esc(d)}</dd>`).join('')}
      <dt>Created</dt><dd>${esc(new Date(r.created).toLocaleString())}</dd>
    </dl>
    ${r.shot ? `<img src="${r.shot.dataUrl}" alt="Screenshot of comment ${r.n}">` : ''}
  </div>
</article>`);
  }
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Comments · ${esc(when.toLocaleDateString())}</title>
<style>
:root { color-scheme: light; --muted: #6e6e7a; --line: #e4e4ea; --accent: #6457f9; }
body { margin: 0 auto; max-width: 860px; padding: 32px 16px; font: 15px/1.5 system-ui, sans-serif; color: #111114; background: #fff; }
h1 { margin: 0 0 4px; } h2 { margin: 36px 0 12px; font-size: 18px; } .lead, .muted { color: var(--muted); }
.env { font-size: 11px; text-transform: uppercase; letter-spacing: .05em; padding: 1px 7px; border-radius: 99px; background: #f5b83d; color: #1a1206; vertical-align: middle; }
article { display: grid; grid-template-columns: 32px minmax(0, 1fr); gap: 12px; padding: 16px 0; border-top: 1px solid var(--line); break-inside: avoid; }
.num { width: 28px; height: 28px; border-radius: 14px 14px 14px 4px; background: var(--accent); color: #fff; display: grid; place-items: center; font: 700 12px ui-monospace, monospace; }
.comment { margin: 0 0 8px; font-size: 16px; white-space: pre-wrap; overflow-wrap: anywhere; }
dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 2px 12px; margin: 0 0 10px; font-size: 13px; }
dt { color: var(--muted); } dd { margin: 0; overflow-wrap: anywhere; }
img { max-width: 100%; border: 1px solid var(--line); border-radius: 8px; }
a { color: var(--accent); }
</style>
</head>
<body>
<h1>Comments</h1>
<p class="lead">Exported ${esc(when.toLocaleString())} · ${list.length} comment${list.length === 1 ? '' : 's'}</p>
${body.join('\n')}
</body>
</html>
`;
}

// ---- Files ----

export interface ExportFile { name: string; type: string; data: Uint8Array | string }

export function fileName(sites: ExportSite[], ext: string, when: Date): string {
  const scope = sites.length === 1 ? hostOf(sites[0]!.origin) : 'all-sites';
  return `comments-${scope}-${when.toISOString().slice(0, 10)}.${ext}`;
}

/**
 * Builds a text format. Markdown and JSON reference their screenshots, so with any they
 * come as a .zip with a screenshots/ folder; the spreadsheet names its screenshot files too.
 */
export function buildTextExport(format: Exclude<ExportFormat, 'pdf'>, sites: ExportSite[], when = new Date()): ExportFile {
  const list = rows(sites);
  if (format === 'html') return { name: fileName(sites, 'html', when), type: 'text/html', data: toHtml(list, when) };
  const [ext, type, text] = format === 'csv'
    ? ['csv', 'text/csv', toCsv(list)] as const
    : format === 'md' ? ['md', 'text/markdown', toMarkdown(list, when)] as const
      : ['json', 'application/json', toJson(sites, list, when)] as const;
  const shots = list.filter((r) => r.shot);
  if (shots.length === 0) return { name: fileName(sites, ext, when), type, data: text };
  const entries: ZipEntry[] = [{ name: fileName(sites, ext, when), data: text }, ...shots.map((r) => ({ name: r.shotFile!, data: r.shot!.bytes }))];
  return { name: fileName(sites, 'zip', when), type: 'application/zip', data: zip(entries, when) };
}

// The export form: which site, which comments, which format. Used by the export page
// (export.ts), opened from the toolbar or the side panel. Exporting doesn't change the comments.

import { isUnsent, type Annotation } from '@agentic-ui/core';
import { ANNOTATIONS_KEY, migrateSite, siteKey, type SiteSettings } from '../shared.js';
import { h, status } from '../ui.js';
import { buildTextExport, fileName, rows, type ExportFile, type ExportFormat, type ExportSite } from './formats.js';
import { renderPdf } from './pdf.js';

export const EXPORT_CSS = /* css */ `
.export { display: grid; gap: 14px; }
.export .formats { display: grid; gap: 8px; }
.export .format { display: grid; grid-template-columns: auto 1fr; gap: 2px 10px; align-items: start; padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); cursor: pointer; }
.export .format:has(input:checked) { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
.export .format input { margin: 3px 0 0; accent-color: var(--accent); }
.export .format b { font-weight: 600; }
.export .format span { grid-column: 2; color: var(--muted); font-size: 12px; }
.export .grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; }
.export .actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.export .summary { color: var(--muted); }
`;

const FORMATS: Array<{ id: ExportFormat; title: string; help: string }> = [
  { id: 'pdf', title: 'PDF report', help: 'A printable document with every comment and its screenshot. Easy to email or attach.' },
  { id: 'csv', title: 'Spreadsheet (CSV)', help: 'One row per comment. Opens in Excel, Numbers or Google Sheets. Screenshots come alongside in a .zip.' },
  { id: 'html', title: 'Web page (HTML)', help: 'One file that opens in any browser, screenshots included. Its text can be copied.' },
  { id: 'md', title: 'Markdown', help: 'Text for developers, wikis and AI agents. Screenshots come alongside in a .zip.' },
  { id: 'json', title: 'JSON', help: 'Every detail the extension captured, for tools and scripts. Screenshots come alongside in a .zip.' },
];

export async function loadSites(): Promise<ExportSite[]> {
  const [local, sync] = await Promise.all([chrome.storage.local.get(null), chrome.storage.sync.get(null)]);
  const sites: ExportSite[] = [];
  for (const [k, v] of Object.entries(local)) {
    const m = ANNOTATIONS_KEY.exec(k);
    if (!m || !Array.isArray(v) || v.length === 0) continue;
    const settings = migrateSite((sync[siteKey(m[1]!)] as SiteSettings | undefined) ?? {});
    sites.push({ origin: m[1]!, ...(settings.env ? { env: settings.env } : {}), notes: v as Annotation[] });
  }
  return sites.sort((a, b) => a.origin.localeCompare(b.origin));
}

function download(file: ExportFile): void {
  const url = URL.createObjectURL(new Blob([file.data as BlobPart], { type: file.type }));
  h('a', { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * The export form for every site with comments, starting on `site` when given.
 * Returns a "no comments yet" note when there's nothing to export.
 */
export async function mountExport(opts: { site?: string | null } = {}): Promise<HTMLElement> {
  const all = await loadSites();
  if (all.length === 0) {
    return h('div', { class: 'card' }, h('p', {}, h('strong', {}, 'No comments yet')),
      h('p', { class: 'muted' }, 'Click the extension icon on a page, then click any element to leave a comment.'));
  }
  const fromPage = opts.site ?? null;
  const scope = h('select', { 'aria-label': 'Which site' },
    h('option', { value: '' }, `All sites (${all.length})`),
    ...all.map((s) => h('option', { value: s.origin, selected: s.origin === fromPage }, `${s.origin.replace(/^https?:\/\//, '')} (${s.notes.length})`)));
  const which = h('select', { 'aria-label': 'Which comments' },
    h('option', { value: 'all' }, 'All comments'),
    h('option', { value: 'drafts' }, 'Only comments not sent yet'));
  const formats = h('div', { class: 'formats', role: 'radiogroup', 'aria-label': 'Format' },
    ...FORMATS.map((f, i) => h('label', { class: 'format' },
      h('input', { type: 'radio', name: 'format', value: f.id, checked: i === 0 }),
      h('b', {}, f.title), h('span', {}, f.help))));
  const summary = h('span', { class: 'summary' });
  const result = h('div', { class: 'status', role: 'status', 'aria-live': 'polite' });
  const button = h('button', { class: 'btn primary', type: 'button', 'data-action': 'export' }, 'Export');

  const chosen = (): ExportSite[] => all
    .filter((s) => !scope.value || s.origin === scope.value)
    .map((s) => ({ ...s, notes: which.value === 'drafts' ? s.notes.filter((a) => isUnsent(a)) : s.notes }))
    .filter((s) => s.notes.length > 0);
  const format = () => (formats.querySelector<HTMLInputElement>('input:checked')?.value ?? 'pdf') as ExportFormat;
  const update = () => {
    const n = chosen().reduce((k, s) => k + s.notes.length, 0);
    summary.textContent = `${n} comment${n === 1 ? '' : 's'} will be exported.`;
    button.disabled = n === 0;
  };
  for (const el of [scope, which, formats]) el.addEventListener('change', update);
  update();

  button.addEventListener('click', () => void (async () => {
    const sites = chosen();
    const when = new Date();
    button.disabled = true;
    try {
      let file: ExportFile;
      const f = format();
      if (f === 'pdf') {
        status(result, 'Building the PDF…', true);
        const bytes = await renderPdf(rows(sites), when, (n) => status(result, `Building the PDF… page ${n}`, true));
        file = { name: fileName(sites, 'pdf', when), type: 'application/pdf', data: bytes };
      } else {
        file = buildTextExport(f, sites, when);
      }
      download(file);
      status(result, `Saved ${file.name} to your downloads.`, true);
    } catch (err) {
      status(result, `Couldn't export: ${err instanceof Error ? err.message : String(err)}`, false);
    } finally {
      update();
    }
  })());

  return (
    h('div', { class: 'card export' },
      h('div', { class: 'grid2' },
        h('label', { class: 'field' }, h('span', {}, 'Site'), scope),
        h('label', { class: 'field' }, h('span', {}, 'Comments'), which)),
      h('div', { class: 'field' }, h('span', {}, 'Format'), formats),
      h('div', { class: 'actions' }, button, summary),
      result)
  );
}


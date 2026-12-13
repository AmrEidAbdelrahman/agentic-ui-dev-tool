// The export page: one site's comments, or every site's, as a PDF, spreadsheet, web
// page, Markdown or JSON file. Opened from the toolbar's Export button (that site) or
// the Export button under a site's notes in the side panel. The form itself is in
// export/panel.ts.

import { EXPORT_CSS, mountExport } from './export/panel.js';
import { originOf } from './shared.js';
import { h, injectCss } from './ui.js';

injectCss();
document.head.append(h('style', {}, /* css */ `
body { padding: 28px 16px 60px; }
.page { max-width: 640px; margin: 0 auto; display: grid; gap: 18px; }
header p { margin: 4px 0 0; }
${EXPORT_CSS}
`));

async function main(): Promise<void> {
  const page = h('div', { class: 'page' });
  document.body.append(page);
  page.append(h('header', {}, h('h1', {}, 'Export comments'),
    h('p', { class: 'muted' }, 'Save your comments as a file to share or keep. Exporting doesn\'t change them: you can export again or send them on later.')));
  page.append(await mountExport({ site: originOf(new URLSearchParams(location.search).get('site') ?? undefined) }));
}

void main();

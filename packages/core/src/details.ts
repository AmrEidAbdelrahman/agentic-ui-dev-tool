// Turns a note's details into short lines for people: Jira issues, exports, the
// clipboard and agents all use them, so every destination says the same thing.

import type { NoteDetails } from './types.js';

const ago = (s: number) => (s < 60 ? `${Math.round(s)} s ago` : `${Math.round(s / 60)} min ago`);
const rate = (v: number, good: number, poor: number) => (v <= good ? 'good' : v <= poor ? 'needs work' : 'poor');
const ms = (v: number) => (v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`);

export function detailLines(d: NoteDetails | undefined): string[] {
  if (!d) return [];
  const out: string[] = [];
  if (d.browser) out.push(`Browser: ${d.browser.name} ${d.browser.version} on ${d.browser.os}`);
  if (d.display) {
    const x = d.display;
    out.push(`Display: ${x.zoom && x.zoom !== 1 ? `zoom ${Math.round(x.zoom * 100)}% · ` : ''}window ${x.window.width}×${x.window.height} · screen ${x.screen.width}×${x.screen.height} @${x.dpr}x · ${x.touch ? 'touch, ' : ''}${x.orientation}`);
  }
  if (d.locale) out.push(`Language: ${d.locale.language} · ${d.locale.timeZone} (${d.locale.utcOffset})`);
  if (d.preferences) {
    const p = d.preferences;
    const on = [p.darkMode && 'dark mode', p.reducedMotion && 'reduced motion', p.highContrast && 'high contrast', p.forcedColors && 'forced colors'].filter(Boolean);
    out.push(`Settings: ${on.length ? on.join(', ') : 'light mode, no accessibility settings'}`);
  }
  if (d.network) {
    const n = d.network;
    out.push(`Network: ${n.online ? 'online' : 'offline'}${n.type ? ` · ${n.type}` : ''}${n.downlinkMbps !== undefined ? ` · ~${n.downlinkMbps} Mbps` : ''}${n.rttMs !== undefined ? ` · ${n.rttMs} ms latency` : ''}${n.saveData ? ' · data saver on' : ''}`);
  }
  if (d.scroll) out.push(`Scrolled: ${d.scroll.y} px of ${d.scroll.height} (${d.scroll.percent}%)`);
  if (d.journey?.length) out.push(`Pages before: ${d.journey.join(' → ')}`);
  if (d.requests) {
    out.push(d.requests.length ? `Failed requests: ${d.requests.map((r) => `${r.url} → ${r.status} (${r.kind}, ${ago(r.secondsAgo)})`).join('; ')}` : 'Failed requests: none');
  }
  if (d.errors) {
    out.push(d.errors.length
      ? `Errors: ${d.errors.map((e) => `${e.message}${e.source ? ` (${e.source})` : ''}${e.count > 1 ? ` ×${e.count}` : ''}, ${ago(e.secondsAgo)}`).join('; ')}`
      : 'Errors: none since the toolbar opened');
  }
  if (d.performance) {
    const p = d.performance;
    const parts = [
      p.loadMs !== undefined && `loaded in ${ms(p.loadMs)}`,
      p.lcpMs !== undefined && `LCP ${ms(p.lcpMs)} (${rate(p.lcpMs, 2500, 4000)})`,
      p.cls !== undefined && `layout shift ${p.cls.toFixed(2)} (${rate(p.cls, 0.1, 0.25)})`,
      p.inpMs !== undefined && `INP ${ms(p.inpMs)} (${rate(p.inpMs, 200, 500)})`,
    ].filter(Boolean);
    if (parts.length) out.push(`Speed: ${parts.join(' · ')}`);
  }
  const e = d.element;
  if (e?.context && (e.context.sections.length || e.context.heading)) {
    out.push(`Located: ${[...e.context.sections.map((s) => `in ${s}`), e.context.heading && `under heading "${e.context.heading}"`].filter(Boolean).join(', ')}`);
  }
  if (e?.state?.length) out.push(`State: ${e.state.join(', ')}`);
  if (e?.accessibility) {
    const a = e.accessibility;
    const contrast = a.contrast !== undefined
      ? `contrast ${a.contrast.toFixed(1)}:1${a.contrastNeeded ? (a.contrast >= a.contrastNeeded ? ' (passes AA)' : ` (fails AA, needs ${a.contrastNeeded}:1)`) : ''}`
      : undefined;
    const parts = [a.role && `role ${a.role}`, a.name ? `name "${a.name}"` : 'no accessible name', contrast].filter(Boolean);
    out.push(`Accessibility: ${parts.join(' · ')}`);
  }
  if (e?.image) {
    const i = e.image;
    const factor = i.shown.width ? i.natural.width / i.shown.width : 0;
    const verdict = factor >= 2 ? ` (${factor.toFixed(1)}× larger than needed)` : factor && factor < 1 ? ' (smaller than shown: blurry)' : '';
    out.push(`Image: shown ${i.shown.width}×${i.shown.height} from a ${i.natural.width}×${i.natural.height} file${verdict}${i.src ? ` · ${i.src}` : ''}`);
  }
  if (e?.link) out.push(`Link: goes to ${e.link}`);
  if (e?.font) out.push(`Font: ${e.font.family}${e.font.status === 'failed' ? " didn't load; a fallback font is shown" : e.font.status === 'system' ? ' (system font)' : ''}`);
  if (d.query && Object.keys(d.query).length) out.push(`URL parameters: ${Object.entries(d.query).map(([k, v]) => `${k}=${v}`).join('&')}`);
  for (const [k, v] of Object.entries(d.pageValues ?? {})) out.push(`${k}: ${v}`);
  if (e?.html) out.push(`HTML: ${e.html}`);
  return out;
}

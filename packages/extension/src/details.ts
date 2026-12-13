// Collects a note's extra details in the content script, as the user's settings
// choose (DETAIL_GROUPS in shared.ts). Each part is independent and best effort: one
// that fails or isn't supported by the browser is left out, never blocking the note.

import { sanitizeHref, sanitizeUrl, type ElementDetails, type NoteDetails, type WindowChannel } from '@agentic-ui/core';
import { parsePageValues, send, type DetailSettings, type SiteSettings } from './shared.js';

/** What the main world recorded since the toolbar opened (main.ts). */
export interface PageDiagnostics {
  errors: Array<{ message: string; source?: string; count: number; at: number }>;
  paths: string[];
}

interface Ctx {
  settings: DetailSettings;
  site: SiteSettings;
  element: Element | null;
  channel: WindowChannel | null;
}

export async function collectDetails(ctx: Ctx): Promise<NoteDetails | undefined> {
  const on = ctx.settings;
  const d: NoteDetails = {};
  const tasks: Array<Promise<void>> = [];
  const run = (fn: () => void | Promise<void>) => tasks.push(Promise.resolve().then(fn).catch(() => {}));

  if (on.browser) run(async () => { d.browser = await browser(); });
  if (on.display) run(async () => { d.display = await display(); });
  if (on.locale) run(() => { d.locale = locale(); });
  if (on.preferences) run(() => { d.preferences = preferences(); });
  if (on.network) run(() => { d.network = network(); });
  if (on.scroll) run(() => { d.scroll = scroll(); });
  if (on.requests) run(() => { d.requests = failedRequests(); });
  if (on.performance) run(async () => { d.performance = await speed(); });
  if (on.errors || on.journey) {
    run(async () => {
      const diag = ctx.channel ? await ctx.channel.request<PageDiagnostics>('diagnostics', undefined, 1000).catch(() => null) : null;
      if (on.errors) {
        const now = Date.now();
        d.errors = (diag?.errors ?? []).slice(-5).map((e) => ({ message: e.message, ...(e.source ? { source: e.source } : {}), count: e.count, secondsAgo: Math.max(0, Math.round((now - e.at) / 1000)) }));
      }
      if (on.journey) {
        const here = location.pathname;
        let from: string | undefined;
        try { const r = new URL(document.referrer); if (r.origin === location.origin) from = r.pathname; } catch { /* no referrer */ }
        const paths = [...(from ? [from] : []), ...(diag?.paths ?? [])].filter((p, i, all) => p !== all[i - 1]);
        while (paths.at(-1) === here) paths.pop();
        if (paths.length) d.journey = paths.slice(-6);
      }
    });
  }
  if (on.query && ctx.site.keepParams?.length) {
    run(() => {
      const params = new URLSearchParams(location.search);
      const kept = Object.fromEntries(ctx.site.keepParams!.filter((k) => params.has(k)).map((k) => [k, params.get(k)!.slice(0, 80)]));
      if (Object.keys(kept).length) d.query = kept;
    });
  }
  if (on.pageValues && ctx.site.pageValues) {
    run(async () => {
      const values: Record<string, string> = {};
      for (const v of parsePageValues(ctx.site.pageValues)) {
        const found = v.kind === 'meta'
          ? document.querySelector<HTMLMetaElement>(`meta[name="${CSS.escape(v.value)}"]`)?.content
          : await ctx.channel?.request<string | null>('global', v.value, 1000).catch(() => null);
        if (found) values[v.label] = found.slice(0, 80);
      }
      if (Object.keys(values).length) d.pageValues = values;
    });
  }
  if (ctx.element?.isConnected) run(() => { const e = elementDetails(ctx.element!, on); if (Object.keys(e).length) d.element = e; });

  await Promise.all(tasks);
  return Object.keys(d).length ? d : undefined;
}

// ---- The tester's setup ----

interface UAData {
  brands?: Array<{ brand: string; version: string }>;
  getHighEntropyValues?(hints: string[]): Promise<{ platform?: string; platformVersion?: string; fullVersionList?: Array<{ brand: string; version: string }> }>;
}

async function browser(): Promise<NoteDetails['browser']> {
  const data = (navigator as Navigator & { userAgentData?: UAData }).userAgentData;
  if (data?.getHighEntropyValues) {
    const v = await data.getHighEntropyValues(['platformVersion', 'fullVersionList']);
    const brands = (v.fullVersionList ?? data.brands ?? []).filter((b) => !/not.?a.?brand/i.test(b.brand));
    // The most specific brand: Edge or Opera over Chrome, Chrome over Chromium.
    const pick = brands.find((b) => !/^(chromium|google chrome)$/i.test(b.brand)) ?? brands.find((b) => /google chrome/i.test(b.brand)) ?? brands[0];
    const name = pick?.brand.replace(/^Google /, '') ?? 'Chromium';
    return { name, version: pick?.version.split('.')[0] ?? '', os: osName(v.platform ?? '', v.platformVersion ?? '') };
  }
  const ua = navigator.userAgent;
  const m = /(Edg|OPR|Firefox|Chrome|Version)\/(\d+)/.exec(ua);
  const name = { Edg: 'Edge', OPR: 'Opera', Firefox: 'Firefox', Chrome: 'Chrome', Version: 'Safari' }[m?.[1] ?? 'Chrome'] ?? 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /Linux/.test(ua) ? 'Linux' : 'unknown OS';
  return { name, version: m?.[2] ?? '', os };
}

function osName(platform: string, version: string): string {
  const major = Number(version.split('.')[0]);
  if (platform === 'Windows') return major >= 13 ? 'Windows 11' : 'Windows 10';
  if (platform === 'macOS') return major ? `macOS ${major}` : 'macOS';
  if (platform === 'Chrome OS') return 'ChromeOS';
  return [platform, platform === 'Android' && major ? major : ''].filter(Boolean).join(' ') || 'unknown OS';
}

async function display(): Promise<NoteDetails['display']> {
  const zoom = await send<number | null>({ type: 'zoom' }).catch(() => null);
  return {
    ...(zoom ? { zoom } : {}),
    screen: { width: screen.width, height: screen.height },
    window: { width: innerWidth, height: innerHeight },
    dpr: Math.round(devicePixelRatio * 100) / 100,
    touch: matchMedia('(pointer: coarse)').matches,
    orientation: innerHeight >= innerWidth ? 'portrait' : 'landscape',
  };
}

function locale(): NoteDetails['locale'] {
  const min = -new Date().getTimezoneOffset();
  const sign = min >= 0 ? '+' : '-';
  const h = Math.floor(Math.abs(min) / 60), m = Math.abs(min) % 60;
  return {
    language: navigator.language,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    utcOffset: `UTC${sign}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`,
  };
}

function preferences(): NoteDetails['preferences'] {
  const q = (s: string) => matchMedia(s).matches;
  return {
    darkMode: q('(prefers-color-scheme: dark)'),
    reducedMotion: q('(prefers-reduced-motion: reduce)'),
    highContrast: q('(prefers-contrast: more)'),
    forcedColors: q('(forced-colors: active)'),
  };
}

function network(): NoteDetails['network'] {
  const c = (navigator as Navigator & { connection?: { effectiveType?: string; downlink?: number; rtt?: number; saveData?: boolean } }).connection;
  return {
    online: navigator.onLine,
    ...(c?.effectiveType ? { type: c.effectiveType } : {}),
    ...(c?.downlink !== undefined ? { downlinkMbps: c.downlink } : {}),
    ...(c?.rtt !== undefined ? { rttMs: c.rtt } : {}),
    ...(c?.saveData ? { saveData: true } : {}),
  };
}

function scroll(): NoteDetails['scroll'] {
  const height = document.documentElement.scrollHeight;
  const max = Math.max(1, height - innerHeight);
  return { y: Math.round(scrollY), height, percent: Math.min(100, Math.round((scrollY / max) * 100)) };
}

// ---- What went wrong ----

/** Requests that returned 400 or above in the last 10 minutes; Chrome reports their status codes. */
function failedRequests(): NonNullable<NoteDetails['requests']> {
  const now = performance.now();
  const entries = [
    ...performance.getEntriesByType('navigation'),
    ...performance.getEntriesByType('resource'),
  ] as Array<PerformanceResourceTiming & { responseStatus?: number }>;
  return entries
    .filter((e) => (e.responseStatus ?? 0) >= 400 && now - e.responseEnd < 600_000)
    .slice(-8)
    .map((e) => ({
      url: shortUrl(e.name),
      status: e.responseStatus!,
      kind: e.entryType === 'navigation' ? 'page' : e.initiatorType,
      secondsAgo: Math.round((now - e.responseEnd) / 1000),
    }));
}

/** The address without its query string, and without the origin when it's this site. */
function shortUrl(url: string): string {
  const clean = sanitizeUrl(url);
  return clean.startsWith(location.origin) ? clean.slice(location.origin.length) || '/' : clean;
}

/** Entries of a type the browser buffered since page load, or none if it doesn't support it. */
function buffered<T extends PerformanceEntry>(type: string, extra: Record<string, unknown> = {}): Promise<T[]> {
  return new Promise((resolve) => {
    if (!PerformanceObserver.supportedEntryTypes?.includes(type)) { resolve([]); return; }
    const all: T[] = [];
    const obs = new PerformanceObserver((list) => all.push(...(list.getEntries() as T[])));
    try { obs.observe({ type, buffered: true, ...extra }); } catch { resolve([]); return; }
    setTimeout(() => { all.push(...(obs.takeRecords() as T[])); obs.disconnect(); resolve(all); }, 60);
  });
}

async function speed(): Promise<NoteDetails['performance']> {
  const out: NonNullable<NoteDetails['performance']> = {};
  const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  if (nav?.loadEventEnd) out.loadMs = Math.round(nav.loadEventEnd);
  const [lcp, shifts, events] = await Promise.all([
    buffered<PerformanceEntry & { startTime: number }>('largest-contentful-paint'),
    buffered<PerformanceEntry & { value: number; hadRecentInput: boolean }>('layout-shift'),
    buffered<PerformanceEntry & { interactionId?: number }>('event', { durationThreshold: 16 }),
  ]);
  if (lcp.length) out.lcpMs = Math.round(lcp.at(-1)!.startTime);
  if (shifts.length || PerformanceObserver.supportedEntryTypes?.includes('layout-shift')) {
    out.cls = Math.round(shifts.filter((s) => !s.hadRecentInput).reduce((n, s) => n + s.value, 0) * 100) / 100;
  }
  const interactions = events.filter((e) => (e.interactionId ?? 0) > 0);
  if (interactions.length) out.inpMs = Math.round(Math.max(...interactions.map((e) => e.duration)));
  return out;
}

// ---- About the element ----

const LANDMARKS = 'main, nav, aside, header, footer, form, dialog, section, article, fieldset, [role="region"], [role="dialog"], [role="navigation"], [role="tabpanel"], [role="menu"], [role="listbox"]';

/** The visible label of a section: its aria-label, what it's labelled by, a legend or its first heading. */
function sectionName(el: Element): string | undefined {
  const label = el.getAttribute('aria-label')
    ?? (el.getAttribute('aria-labelledby') ? document.getElementById(el.getAttribute('aria-labelledby')!.split(/\s+/)[0]!)?.textContent : null)
    ?? el.querySelector(':scope > legend, h1, h2, h3, h4, h5, h6')?.textContent;
  const text = label?.replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 50) : undefined;
}

function elementDetails(el: Element, on: DetailSettings): ElementDetails {
  const e: ElementDetails = {};
  const cs = getComputedStyle(el);
  if (on.context) {
    const sections: string[] = [];
    for (let p = el.parentElement?.closest(LANDMARKS); p; p = p.parentElement?.closest(LANDMARKS) ?? null) {
      const name = sectionName(p);
      const kind = p.getAttribute('role') ?? p.tagName.toLowerCase();
      sections.unshift(name ? `${name} (${kind})` : kind);
      if (sections.length >= 4) break;
    }
    // The last heading before the element in the page.
    let heading: string | undefined;
    for (const hd of document.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
      if (hd === el || hd.contains(el)) break;
      if (hd.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) heading = hd.textContent?.replace(/\s+/g, ' ').trim().slice(0, 60);
      else break;
    }
    if (sections.length || heading) e.context = { sections, ...(heading ? { heading } : {}) };
  }
  if (on.state) {
    const s: string[] = [];
    const a = (n: string) => el.getAttribute(n);
    if ((el as HTMLButtonElement).disabled || a('aria-disabled') === 'true') s.push('disabled');
    if ((el as HTMLInputElement).readOnly) s.push('read-only');
    if ((el as HTMLInputElement).required || a('aria-required') === 'true') s.push('required');
    if (el.matches?.(':invalid') || a('aria-invalid') === 'true') s.push('invalid');
    if ((el as HTMLInputElement).checked || a('aria-checked') === 'true') s.push('checked');
    if (a('aria-expanded') === 'true') s.push('expanded'); else if (a('aria-expanded') === 'false') s.push('collapsed');
    if (a('aria-pressed') === 'true') s.push('pressed');
    if (a('aria-selected') === 'true') s.push('selected');
    if (document.activeElement === el) s.push('focused');
    if (cs.visibility === 'hidden' || Number(cs.opacity) === 0) s.push('invisible');
    const html = el as HTMLElement;
    const clips = cs.overflow !== 'visible' || cs.textOverflow === 'ellipsis' || cs.webkitLineClamp !== 'none';
    if (clips && (html.scrollWidth > html.clientWidth + 1 || html.scrollHeight > html.clientHeight + 1) && el.textContent?.trim()) s.push('text cut off');
    if (s.length) e.state = s;
  }
  if (on.accessibility) e.accessibility = accessibility(el, cs);
  if (on.image) {
    const img = el instanceof HTMLImageElement ? el : el.querySelector('img');
    if (img && img.naturalWidth) {
      const r = img.getBoundingClientRect();
      const src = sanitizeHref(img.currentSrc || img.src, location.href);
      e.image = { ...(src ? { src } : {}), natural: { width: img.naturalWidth, height: img.naturalHeight }, shown: { width: Math.round(r.width * devicePixelRatio), height: Math.round(r.height * devicePixelRatio) } };
    }
  }
  if (on.link) {
    const a = el.closest('a[href]');
    const href = a ? sanitizeHref(a.getAttribute('href')!, location.href) : undefined;
    if (href) e.link = href;
  }
  if (on.font) {
    const family = cs.fontFamily.split(',')[0]!.trim().replace(/^["']|["']$/g, '');
    if (family && !/^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-\w+|-apple-system|BlinkMacSystemFont)$/i.test(family)) {
      const faces = [...document.fonts].filter((f) => f.family.replace(/^["']|["']$/g, '') === family);
      const status = faces.length === 0 ? 'system' : faces.some((f) => f.status === 'loaded') ? 'loaded' : faces.some((f) => f.status === 'error' || f.status === 'unloaded') ? 'failed' : 'loaded';
      e.font = { family, status };
    }
  }
  if (on.html) e.html = htmlSnippet(el);
  return e;
}

const IMPLICIT_ROLES: Record<string, string> = {
  a: 'link', button: 'button', select: 'combobox', textarea: 'textbox', img: 'img', nav: 'navigation', main: 'main',
  h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', h5: 'heading', h6: 'heading', ul: 'list', ol: 'list', li: 'listitem',
  table: 'table', form: 'form', dialog: 'dialog', aside: 'complementary', header: 'banner', footer: 'contentinfo', label: 'label',
};

function accessibility(el: Element, cs: CSSStyleDeclaration): ElementDetails['accessibility'] {
  const tag = el.tagName.toLowerCase();
  const type = (el as HTMLInputElement).type;
  const implicit = tag === 'a' && !el.hasAttribute('href') ? undefined : IMPLICIT_ROLES[tag];
  const role = el.getAttribute('role')
    ?? (tag === 'input' ? ({ checkbox: 'checkbox', radio: 'radio', range: 'slider', button: 'button', submit: 'button', search: 'searchbox' }[type] ?? 'textbox') : implicit);
  const byId = (ids: string) => ids.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
  const labelFor = el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent : null;
  const raw = el.getAttribute('aria-label')
    ?? (el.getAttribute('aria-labelledby') ? byId(el.getAttribute('aria-labelledby')!) : null)
    ?? labelFor ?? el.closest('label')?.textContent
    ?? (el as HTMLImageElement).alt ?? el.getAttribute('title')
    ?? (['input', 'select', 'textarea'].includes(tag) ? (el as HTMLInputElement).placeholder : el.textContent);
  const name = raw?.replace(/\s+/g, ' ').trim().slice(0, 80);
  const out: NonNullable<ElementDetails['accessibility']> = { ...(role ? { role } : {}), ...(name ? { name } : {}) };
  // Contrast of the element's own text against what's behind it.
  const hasText = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim());
  const fg = parseColor(cs.color);
  const bg = hasText && fg ? background(el) : null;
  if (fg && bg) {
    const text = blend(fg, bg);
    const ratio = contrast(text, bg);
    const size = parseFloat(cs.fontSize), bold = Number(cs.fontWeight) >= 700;
    out.contrast = Math.round(ratio * 10) / 10;
    out.contrastNeeded = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5;
  }
  return out;
}

type RGBA = [number, number, number, number];

function parseColor(c: string): RGBA | null {
  const m = /rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)/.exec(c);
  if (!m) return null;
  const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  return [Number(m[1]), Number(m[2]), Number(m[3]), a];
}

const blend = (top: RGBA, under: RGBA): RGBA => [0, 1, 2].map((i) => top[i]! * top[3] + under[i]! * (1 - top[3])).concat(1) as RGBA;

/** The solid color behind an element, or null when there's an image or gradient in the way. */
function background(el: Element): RGBA | null {
  const layers: RGBA[] = [];
  for (let p: Element | null = el; p; p = p.parentElement) {
    const s = getComputedStyle(p);
    if (s.backgroundImage !== 'none') return null;
    const c = parseColor(s.backgroundColor);
    if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; }
  }
  return layers.reduceRight<RGBA>((under, top) => blend(top, under), [255, 255, 255, 1]);
}

function contrast(a: RGBA, b: RGBA): number {
  const lum = (c: RGBA) => {
    const [r, g, bl] = c.slice(0, 3).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** The element's HTML, short, with form values and scripts left out. */
function htmlSnippet(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  for (const n of [copy, ...copy.querySelectorAll('*')]) {
    if (n.matches('script, style, svg')) { n.replaceChildren(); continue; }
    if (n.matches('input, textarea, select')) { n.removeAttribute('value'); n.textContent = ''; }
    for (const attr of [...n.attributes]) if (attr.name.startsWith('on') || attr.name === 'style') n.removeAttribute(attr.name);
  }
  const html = copy.outerHTML.replace(/\s+/g, ' ');
  return html.length > 400 ? `${html.slice(0, 399)}…` : html;
}

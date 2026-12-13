import type { Annotation, BuildInfo, ElementInfo, PageInfo, Rect, Target } from './types.js';
import { AdapterRegistry } from './adapters.js';
import { buildAnchors } from './anchors.js';
import { DEFAULT_IGNORE_ATTRIBUTE, isIgnored, isPasswordRelated, sanitizeUrl } from './privacy.js';
import { buildSelector } from './selector.js';

export const AREA_MAX_ELEMENTS = 20;
export const SELECTED_TEXT_MAX_LENGTH = 500;

export const DEFAULT_STYLE_PROPERTIES = [
  'display', 'position', 'width', 'height', 'margin', 'padding', 'gap',
  'flex-direction', 'justify-content', 'align-items',
  'color', 'background-color', 'font-size', 'font-weight', 'border-radius',
];

export interface CaptureOptions {
  registry?: AdapterRegistry;
  ignoreAttribute?: string;
  styleProperties?: string[];
  /** Elements the host owns, such as the toolbar's shadow host, which are never captured. */
  exclude?: (el: Element) => boolean;
}

function toRect(r: DOMRect | Rect): Rect {
  return { x: r.x, y: r.y, width: r.width, height: r.height };
}

function capturable(el: Element, opts: CaptureOptions): boolean {
  if (opts.exclude?.(el)) return false;
  if (isIgnored(el, opts.ignoreAttribute ?? DEFAULT_IGNORE_ATTRIBUTE)) return false;
  return !isPasswordRelated(el);
}

function computedStyles(el: Element, props: string[]): Record<string, string> | undefined {
  const view = el.ownerDocument.defaultView;
  if (!view || props.length === 0) return undefined;
  const cs = view.getComputedStyle(el);
  const out: Record<string, string> = {};
  for (const p of props) {
    const v = cs.getPropertyValue(p);
    if (v) out[p] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Captures one element, or returns null if it is excluded, ignored, or a password field. */
export async function captureElement(el: Element, opts: CaptureOptions = {}): Promise<ElementInfo | null> {
  if (!capturable(el, opts)) return null;
  const info: ElementInfo = {
    selector: buildSelector(el),
    tag: el.tagName.toLowerCase(),
    rect: toRect(el.getBoundingClientRect()),
    anchors: buildAnchors(el, opts.ignoreAttribute),
  };
  const styles = computedStyles(el, opts.styleProperties ?? DEFAULT_STYLE_PROPERTIES);
  if (styles) info.styles = styles;
  const component = await opts.registry?.resolve(el);
  if (component) info.component = component;
  const root = el.getRootNode();
  if (root instanceof ShadowRoot) info.shadowHost = buildSelector(root.host);
  return info;
}

export async function elementTarget(els: Element[], opts: CaptureOptions = {}): Promise<Target | null> {
  const elements = (await Promise.all(els.map((el) => captureElement(el, opts)))).filter(
    (e): e is ElementInfo => e !== null,
  );
  return elements.length > 0 ? { kind: 'element', elements } : null;
}

export async function textTarget(range: Range, opts: CaptureOptions = {}): Promise<Target | null> {
  const text = range.toString().replace(/\s+/g, ' ').trim().slice(0, SELECTED_TEXT_MAX_LENGTH);
  if (!text) return null;
  const common = range.commonAncestorContainer;
  const el = common.nodeType === Node.ELEMENT_NODE ? (common as Element) : common.parentElement;
  if (!el) return null;
  const element = await captureElement(el, opts);
  return element ? { kind: 'text', text, element } : null;
}

function inside(r: Rect, area: Rect): boolean {
  return (
    r.width > 0 && r.height > 0 &&
    r.x >= area.x && r.y >= area.y &&
    r.x + r.width <= area.x + area.width &&
    r.y + r.height <= area.y + area.height
  );
}

/** The outermost elements fully inside `rect`, up to 20 in document order. */
export async function areaTarget(rect: Rect, doc: Document = document, opts: CaptureOptions = {}): Promise<Target> {
  const found: Element[] = [];
  let omitted = 0;
  const visit = (el: Element): void => {
    if (!capturable(el, opts)) return;
    if (inside(toRect(el.getBoundingClientRect()), rect)) {
      if (found.length < AREA_MAX_ELEMENTS) found.push(el);
      else omitted++;
      return; // outermost only: don't descend
    }
    for (const child of Array.from(el.children)) visit(child);
  };
  if (doc.body) visit(doc.body);
  const elements = (await Promise.all(found.map((el) => captureElement(el, opts)))).filter(
    (e): e is ElementInfo => e !== null,
  );
  const target: Target = { kind: 'area', rect: { ...rect }, elements };
  if (omitted > 0) target.omitted = omitted;
  return target;
}

export function pageInfo(win: Window = window, registry?: AdapterRegistry): PageInfo {
  const info: PageInfo = {
    url: sanitizeUrl(win.location.href),
    title: win.document.title,
    viewport: { width: win.innerWidth, height: win.innerHeight, dpr: win.devicePixelRatio || 1 },
    colorScheme: win.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
  };
  const route = registry?.route();
  if (route) info.route = route;
  const hash = hashRoute(win.location.hash);
  if (hash) info.hashRoute = hash;
  return info;
}

/** The route in a URL's hash, for apps that route there ("#/orders/12", "#!/orders"); '' for an ordinary anchor. */
export function hashRoute(hash: string): string {
  return /^#!?\//.test(hash) ? hash.split('?')[0]!.replace(/\/+$/, '') || '#' : '';
}

/**
 * Whether a note was made on the page at `href`. Selectors repeat across pages (a layout's
 * header, the same card on two lists), so a note only attaches on its own page: the same
 * origin and path, the same hash route when the note recorded one, and the same values for
 * the URL parameters the site keeps (its details' `query`), e.g. ?page=orders.
 */
export function onPage(a: Pick<Annotation, 'page' | 'details'>, href: string, opts: { anyOrigin?: boolean } = {}): boolean {
  let at: URL, here: URL;
  try { at = new URL(a.page.url); here = new URL(href); } catch { return true; }
  const path = (u: URL) => u.pathname.replace(/\/+$/, '');
  // `anyOrigin`: a linked site's notes (localhost showing staging's tickets) are on the same paths.
  if ((!opts.anyOrigin && at.origin !== here.origin) || path(at) !== path(here)) return false;
  // Notes from before hash routes were recorded match any hash, as they did.
  if (a.page.hashRoute !== undefined && a.page.hashRoute !== hashRoute(here.hash)) return false;
  const kept = a.details?.query;
  if (kept) for (const [k, v] of Object.entries(kept)) if (here.searchParams.get(k) !== v) return false;
  return true;
}

export function uuid(): string {
  const c = globalThis.crypto;
  if (typeof c?.randomUUID === 'function') return c.randomUUID();
  // crypto.randomUUID needs a secure context; dev servers opened by IP aren't one.
  const b = new Uint8Array(16);
  c.getRandomValues(b);
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function createAnnotation(input: {
  comment: string;
  page: PageInfo;
  target: Target;
  build?: BuildInfo;
  extensions?: Record<string, unknown>;
}): Annotation {
  const a: Annotation = {
    schemaVersion: 1,
    id: uuid(),
    createdAt: new Date().toISOString(),
    comment: input.comment,
    status: 'draft',
    page: input.page,
    target: input.target,
  };
  if (input.build) a.build = input.build;
  if (input.extensions) a.extensions = input.extensions;
  return a;
}

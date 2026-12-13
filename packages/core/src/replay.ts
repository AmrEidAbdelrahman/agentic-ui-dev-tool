// Reading a flow's replay: the rrweb events recorded with "Video + replay". An agent
// can't watch the replay, so this turns it into text: what was clicked and typed, what
// changed on the page right after, and the page's HTML at any moment of the recording.
//
// rrweb's own replayer needs a browser. This rebuilds a plain node tree from the full
// snapshot and the DOM mutations, which is all that's needed to print HTML, and runs
// anywhere (the bridge, the CLI, tests).

import type { FlowCounts, FlowEvent } from './types.js';

/** One rrweb event, as recorded. Only the fields read here are typed. */
export interface ReplayEvent {
  type: number;
  timestamp: number;
  data: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** The replay in flow.json: `{ replay: { format, events } }`. */
export interface FlowReplay {
  format: 'rrweb';
  /** rrweb's version that recorded it. */
  version: string;
  events: ReplayEvent[];
}

/** A step as the inspector needs it: when (ms from the start), and what the note said. */
export interface ReplayStep { step: number; t: number; id?: string; comment?: string; selector?: string }

/** What `inspectFlow` reads: flow.json, or the file the bridge saves for an agent. */
export interface FlowFile {
  flow?: { startedAt?: string; durationMs?: number; page?: { url: string; title: string }; counts?: FlowCounts };
  steps?: Array<{ id?: string; comment?: string; flow?: { step: number; t: number }; target?: { elements?: Array<{ selector?: string }>; element?: { selector?: string } } }>;
  events?: FlowEvent[];
  replay?: FlowReplay;
}

// rrweb's numbers (from @rrweb/types), kept here so core has no dependency.
const EV = { FullSnapshot: 2, Incremental: 3, Meta: 4 } as const;
const SRC = { Mutation: 0, MouseInteraction: 2, Scroll: 3, Input: 5 } as const;
const NODE = { Document: 0, DocumentType: 1, Element: 2, Text: 3, CDATA: 4, Comment: 5 } as const;
/**
 * The recorder's mark for a real page load: rrweb takes a new snapshot (with a Meta event)
 * for other reasons too, such as starting a new piece, so a Meta alone isn't a page load.
 */
export const PAGE_LOAD_TAG = 'agentic-ui-page';
const CLICKS: Record<number, string> = { 2: 'Clicked', 3: 'Right-clicked', 4: 'Double-clicked', 9: 'Tapped' };

interface Node {
  id: number;
  type: number;
  tag?: string;
  attrs: Record<string, string>;
  text?: string;
  children: Node[];
  parent?: Node;
  /** The input's value, from Input events: shown as a value attribute. */
  value?: string;
  checked?: boolean;
}

/** A page rebuilt from a replay, at some moment. */
export class ReplayDom {
  private nodes = new Map<number, Node>();
  root: Node | null = null;
  url = '';
  size: { width: number; height: number } | null = null;

  apply(e: ReplayEvent): void {
    if (e.type === EV.Meta) {
      this.url = String(e.data?.href ?? '');
      if (e.data?.width) this.size = { width: e.data.width, height: e.data.height };
    } else if (e.type === EV.FullSnapshot) {
      this.nodes.clear();
      this.root = this.build(e.data?.node, undefined);
    } else if (e.type === EV.Incremental) {
      const d = e.data;
      if (d?.source === SRC.Mutation) this.mutate(d);
      else if (d?.source === SRC.Input) {
        const n = this.nodes.get(d.id);
        if (n) { n.value = String(d.text ?? ''); n.checked = !!d.isChecked; }
      }
    }
  }

  node(id: number): Node | undefined { return this.nodes.get(id); }

  private build(s: any, parent: Node | undefined): Node | null { // eslint-disable-line @typescript-eslint/no-explicit-any
    if (!s || typeof s.id !== 'number') return null;
    const n: Node = { id: s.id, type: s.type, attrs: {}, children: [], ...(parent ? { parent } : {}) };
    if (s.type === NODE.Element) {
      n.tag = String(s.tagName ?? 'div').toLowerCase();
      for (const [k, v] of Object.entries(s.attributes ?? {})) if (typeof v === 'string' || typeof v === 'number' || v === true) n.attrs[k] = v === true ? '' : String(v);
    } else if (s.type === NODE.Text || s.type === NODE.Comment || s.type === NODE.CDATA) {
      n.text = String(s.textContent ?? '');
    }
    this.nodes.set(n.id, n);
    for (const c of s.childNodes ?? []) { const child = this.build(c, n); if (child) n.children.push(child); }
    return n;
  }

  private mutate(d: any): void { // eslint-disable-line @typescript-eslint/no-explicit-any
    for (const r of d.removes ?? []) {
      const n = this.nodes.get(r.id);
      if (!n) continue;
      const p = n.parent ?? this.nodes.get(r.parentId);
      if (p) p.children = p.children.filter((c) => c !== n);
      this.forget(n);
    }
    // Adds can refer to siblings added later in the same batch: retry until nothing moves.
    let pending: any[] = [...(d.adds ?? [])]; // eslint-disable-line @typescript-eslint/no-explicit-any
    for (let pass = 0; pending.length && pass < 50; pass++) {
      const next: typeof pending = [];
      for (const a of pending) if (!this.add(a)) next.push(a);
      if (next.length === pending.length) break;
      pending = next;
    }
    for (const t of d.texts ?? []) { const n = this.nodes.get(t.id); if (n) n.text = t.value ?? ''; }
    for (const a of d.attributes ?? []) {
      const n = this.nodes.get(a.id);
      if (!n) continue;
      for (const [k, v] of Object.entries(a.attributes ?? {})) {
        if (v === null) delete n.attrs[k];
        else if (typeof v === 'string') n.attrs[k] = v;
        else if (k === 'style' && v && typeof v === 'object') n.attrs.style = styleText(n.attrs.style ?? '', v as Record<string, unknown>);
      }
    }
  }

  private add(a: any): boolean { // eslint-disable-line @typescript-eslint/no-explicit-any
    const parent = this.nodes.get(a.parentId);
    if (!parent) return false;
    const next = a.nextId != null ? this.nodes.get(a.nextId) : undefined;
    const prev = a.previousId != null ? this.nodes.get(a.previousId) : undefined;
    if (a.nextId != null && !next && !prev) return false;
    const old = this.nodes.get(a.node?.id);
    if (old) { if (old.parent) old.parent.children = old.parent.children.filter((c) => c !== old); this.forget(old); }
    const n = this.build(a.node, parent);
    if (!n) return true;
    const i = next ? parent.children.indexOf(next) : prev ? parent.children.indexOf(prev) + 1 : -1;
    if (i >= 0) parent.children.splice(i, 0, n); else parent.children.push(n);
    return true;
  }

  private forget(n: Node): void {
    this.nodes.delete(n.id);
    for (const c of n.children) this.forget(c);
  }
}

function styleText(current: string, change: Record<string, unknown>): string {
  const props = new Map(current.split(';').map((s) => s.split(':')).filter((p) => p.length >= 2).map(([k, ...v]) => [k!.trim(), v.join(':').trim()] as const));
  for (const [k, v] of Object.entries(change)) {
    if (v === false || v == null) props.delete(k);
    else props.set(k, Array.isArray(v) ? `${v[0]}${v[1] ? ` !${v[1]}` : ''}` : String(v));
  }
  return [...props].map(([k, v]) => `${k}: ${v}`).join('; ');
}

// ---- Describing nodes ----

const ANCHOR_ATTRS = ['data-testid', 'data-test', 'data-cy', 'data-qa', 'id', 'name', 'aria-label', 'role', 'type', 'href'];

/** e.g. button[data-testid="apply-filters"] "Apply". */
export function describeNode(n: Node | undefined): string {
  if (!n) return 'an element that is no longer on the page';
  const el = n.type === NODE.Element ? n : n.parent;
  if (!el?.tag) return 'the page';
  const attrs = ANCHOR_ATTRS.filter((k) => el.attrs[k] !== undefined && el.attrs[k] !== '').slice(0, 2).map((k) => k === 'id' ? `#${el.attrs.id}` : `[${k}="${clip(el.attrs[k]!, 60)}"]`).join('');
  const classes = attrs ? '' : (el.attrs.class ?? '').split(/\s+/).filter(Boolean).slice(0, 3).map((c) => `.${c}`).join('');
  const text = clip(textOf(el).replace(/\s+/g, ' ').trim(), 60);
  return `${el.tag}${attrs || classes}${text ? ` "${text}"` : ''}`;
}

function textOf(n: Node): string {
  if (n.type === NODE.Text) return n.text ?? '';
  if (n.tag === 'script' || n.tag === 'style') return '';
  return n.children.map(textOf).join(' ');
}

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

// ---- Selectors (a simple subset: tag#id.class[attr="v"], descendant and >) ----

interface Compound { tag?: string; id?: string; classes: string[]; attrs: Array<[string, string | null]> }

function parseSelector(sel: string): Array<{ c: Compound; child: boolean }> | null {
  const out: Array<{ c: Compound; child: boolean }> = [];
  const parts = sel.trim().replace(/\s*>\s*/g, ' > ').split(/\s+/);
  let child = false;
  for (const p of parts) {
    if (p === '>') { child = true; continue; }
    const c: Compound = { classes: [], attrs: [] };
    const tag = /^([a-zA-Z][\w-]*|\*)/.exec(p);
    if (tag && tag[1] !== '*') c.tag = tag[1]!.toLowerCase();
    const re = /#([\w-]+)|\.([\w-]+)|\[([\w:-]+)(?:=\s*"?([^"\]]*)"?)?\]/y;
    let m: RegExpExecArray | null;
    let pos = tag ? tag[0].length : 0;
    re.lastIndex = pos;
    while (pos < p.length && (m = re.exec(p))) {
      if (m[1]) c.id = m[1];
      if (m[2]) c.classes.push(m[2]);
      if (m[3]) c.attrs.push([m[3], m[4] ?? null]);
      pos = re.lastIndex;
    }
    if (pos < p.length) return null;
    out.push({ c, child });
    child = false;
  }
  return out.length ? out : null;
}

function matchesCompound(n: Node, c: Compound): boolean {
  if (n.type !== NODE.Element) return false;
  if (c.tag && n.tag !== c.tag) return false;
  if (c.id && n.attrs.id !== c.id) return false;
  const cls = (n.attrs.class ?? '').split(/\s+/);
  if (c.classes.some((k) => !cls.includes(k))) return false;
  return c.attrs.every(([k, v]) => n.attrs[k] !== undefined && (v === null || n.attrs[k] === v));
}

function matches(n: Node, chain: Array<{ c: Compound; child: boolean }>): boolean {
  let i = chain.length - 1;
  if (!matchesCompound(n, chain[i]!.c)) return false;
  let cur = n.parent;
  while (i > 0) {
    const needChild = chain[i]!.child;
    i--;
    while (cur && !matchesCompound(cur, chain[i]!.c)) { if (needChild) return false; cur = cur.parent; }
    if (!cur) return false;
    cur = cur.parent;
  }
  return true;
}

/** Elements matching a selector, in document order. Null when the selector is beyond the supported subset. */
export function querySelectorAll(root: Node | null, sel: string): Node[] | null {
  const chain = parseSelector(sel);
  if (!chain) return null;
  const out: Node[] = [];
  const walk = (n: Node) => { if (matches(n, chain)) out.push(n); n.children.forEach(walk); };
  if (root) walk(root);
  return out;
}

// ---- HTML ----

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const escText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/** The node as HTML, without scripts, styles or SVG paths: what an agent needs to read the page. */
export function toHtml(n: Node, indent = 0): string {
  const pad = '  '.repeat(indent);
  if (n.type === NODE.Text) { const t = (n.text ?? '').replace(/\s+/g, ' ').trim(); return t ? `${pad}${escText(clip(t, 400))}\n` : ''; }
  if (n.type === NODE.Comment || n.type === NODE.CDATA || n.type === NODE.DocumentType) return '';
  if (n.type === NODE.Document) return n.children.map((c) => toHtml(c, indent)).join('');
  const tag = n.tag ?? 'div';
  if (tag === 'script' || tag === 'noscript' || tag === 'style' || tag === 'link' || tag === 'meta') return '';
  const attrs = Object.entries(n.attrs).filter(([k]) => !k.startsWith('rr_') && k !== '_cssText' && k !== 'd' && k !== 'style' || (k === 'style' && n.attrs.style!.length < 120));
  if (n.value !== undefined) attrs.push(['value', n.value]);
  if (n.checked) attrs.push(['checked', '']);
  const open = `${pad}<${tag}${attrs.map(([k, v]) => v === '' ? ` ${k}` : ` ${k}="${escAttr(clip(v, 300))}"`).join('')}>`;
  if (VOID.has(tag)) return `${open}\n`;
  if (tag === 'svg') return `${open}…</svg>\n`;
  const inner = n.children.map((c) => toHtml(c, indent + 1)).join('');
  if (!inner) return `${open}</${tag}>\n`;
  const oneLine = !inner.slice(0, -1).includes('\n') && inner.length < 120;
  return oneLine ? `${open}${inner.trim()}</${tag}>\n` : `${open}\n${inner}${pad}</${tag}>\n`;
}

// ---- The flow as text ----

/** A moment in the replay worth telling an agent about. */
export interface ReplayMoment {
  /** Ms from the start of the recording. */
  t: number;
  kind: 'page' | 'click' | 'input' | 'step' | 'error' | 'warning' | 'network';
  text: string;
  /** For a click: what changed on the page in the next 2 seconds. */
  after?: string[];
}

const AFTER_MS = 2000;

/** Replay events and their start: the recording's start when it's known, else the first event. */
function eventsOf(file: FlowFile): { events: ReplayEvent[]; start: number } {
  const events = (file.replay?.events ?? []).slice().sort((a, b) => a.timestamp - b.timestamp);
  const started = file.flow?.startedAt ? Date.parse(file.flow.startedAt) : NaN;
  return { events, start: Number.isFinite(started) ? started : events[0]?.timestamp ?? 0 };
}

export function replaySteps(file: FlowFile): ReplayStep[] {
  return (file.steps ?? []).filter((a) => a.flow).map((a) => {
    const sel = a.target?.elements?.[0]?.selector ?? a.target?.element?.selector;
    return { step: a.flow!.step, t: a.flow!.t, ...(a.id ? { id: a.id } : {}), ...(a.comment ? { comment: a.comment } : {}), ...(sel ? { selector: sel } : {}) };
  }).sort((a, b) => a.step - b.step);
}

/** Everything that happened, in order: page loads, clicks (with what changed after), typing, steps and problems. */
export function flowTimeline(file: FlowFile): ReplayMoment[] {
  const { events, start } = eventsOf(file);
  const dom = new ReplayDom();
  const out: ReplayMoment[] = [];
  let watching: { moment: ReplayMoment; until: number; seen: Set<string> } | null = null;
  let lastInput: ReplayMoment | null = null;
  // Page loads: the recorder's marks when it made them; for older recordings, a snapshot
  // whose address differs from the one before (a reload of the same address is missed).
  const marked = events.some((e) => e.type === 5 && e.data?.tag === PAGE_LOAD_TAG);
  let lastHref: string | null = null;
  for (const e of events) {
    const t = Math.max(0, e.timestamp - start);
    if (watching && e.timestamp > watching.until) watching = null;
    if (watching && e.type === EV.Incremental && e.data?.source === SRC.Mutation) {
      for (const line of changeLines(dom, e.data)) {
        if (watching.seen.has(line) || watching.seen.size >= 8) continue;
        watching.seen.add(line);
        (watching.moment.after ??= []).push(`+${((e.timestamp - (watching.until - AFTER_MS)) / 1000).toFixed(1)}s ${line}`);
      }
    }
    dom.apply(e);
    if (e.type === 5 && marked && e.data?.tag === PAGE_LOAD_TAG) out.push({ t, kind: 'page', text: `Page: ${e.data.payload?.href ?? ''}` });
    else if (e.type === EV.Meta) {
      const href = String(e.data?.href ?? '');
      if (!marked && href !== lastHref) out.push({ t, kind: 'page', text: `Page: ${href}` });
      lastHref = href;
    } else if (e.type === EV.Incremental && e.data?.source === SRC.MouseInteraction && CLICKS[e.data.type]) {
      const m: ReplayMoment = { t, kind: 'click', text: `${CLICKS[e.data.type]} ${describeNode(dom.node(e.data.id))}` };
      out.push(m);
      watching = { moment: m, until: e.timestamp + AFTER_MS, seen: new Set() };
      lastInput = null;
    } else if (e.type === EV.Incremental && e.data?.source === SRC.Input) {
      const n = dom.node(e.data.id);
      const text = `Typed in ${describeNode(n)}: ${n?.attrs.type === 'checkbox' || n?.attrs.type === 'radio' ? (e.data.isChecked ? 'checked' : 'unchecked') : JSON.stringify(clip(String(e.data.text ?? ''), 80))}`;
      // One line per field, not per keystroke.
      if (lastInput && lastInput.text.startsWith(`Typed in ${describeNode(n)}:`)) { lastInput.text = text; } else { lastInput = { t, kind: 'input', text }; out.push(lastInput); }
    }
  }
  for (const s of replaySteps(file)) out.push({ t: s.t, kind: 'step', text: `Step ${s.step}${s.comment ? `: ${clip(s.comment.replace(/\s+/g, ' '), 200)}` : ''}${s.selector ? ` (${s.selector})` : ''}` });
  for (const p of file.events ?? []) out.push({ t: p.t, kind: p.kind, text: `${p.kind === 'network' ? 'Failed request' : p.kind === 'error' ? 'Error' : 'Warning'}: ${clip(p.message, 200)}${p.count > 1 ? ` ×${p.count}` : ''}` });
  return out.sort((a, b) => a.t - b.t);
}

/** What a mutation batch did, in words: classes added or removed, text changed, children added or removed. */
function changeLines(dom: ReplayDom, d: any): string[] { // eslint-disable-line @typescript-eslint/no-explicit-any
  const lines: string[] = [];
  for (const a of d.attributes ?? []) {
    const n = dom.node(a.id);
    if (!n) continue;
    for (const [k, v] of Object.entries(a.attributes ?? {})) {
      if (k === 'class') {
        const before = new Set((n.attrs.class ?? '').split(/\s+/).filter(Boolean));
        const after = new Set(typeof v === 'string' ? v.split(/\s+/).filter(Boolean) : []);
        const added = [...after].filter((c) => !before.has(c));
        const removed = [...before].filter((c) => !after.has(c));
        if (added.length) lines.push(`${describeNode(n)} got class ${added.join(' ')}`);
        if (removed.length) lines.push(`${describeNode(n)} lost class ${removed.join(' ')}`);
      } else if (['disabled', 'aria-busy', 'aria-expanded', 'aria-hidden', 'hidden', 'aria-invalid', 'open'].includes(k)) {
        lines.push(`${describeNode(n)} ${v === null ? `lost ${k}` : `got ${k}="${clip(String(v), 40)}"`}`);
      }
    }
  }
  for (const t of d.texts ?? []) {
    const n = dom.node(t.id);
    const v = String(t.value ?? '').replace(/\s+/g, ' ').trim();
    if (n && v && v !== (n.text ?? '').replace(/\s+/g, ' ').trim()) lines.push(`text of ${describeNode(n.parent)} changed to "${clip(v, 80)}"`);
  }
  const added = new Map<number, number>();
  for (const a of d.adds ?? []) if (a.node?.type === NODE.Element) added.set(a.parentId, (added.get(a.parentId) ?? 0) + 1);
  for (const [p, k] of added) if (dom.node(p)) lines.push(`${k} element${k === 1 ? '' : 's'} added to ${describeNode(dom.node(p))}`);
  const removed = new Map<number, number>();
  for (const r of d.removes ?? []) if (dom.node(r.id)?.type === NODE.Element) removed.set(r.parentId, (removed.get(r.parentId) ?? 0) + 1);
  for (const [p, k] of removed) if (dom.node(p)) lines.push(`${k} element${k === 1 ? '' : 's'} removed from ${describeNode(dom.node(p))}${dom.node(p)!.children.filter((c) => c.type === NODE.Element).length === k ? ' (now empty)' : ''}`);
  return lines;
}

/** The page as it was at `t` ms from the start. */
export function domAt(file: FlowFile, t: number): ReplayDom {
  const { events, start } = eventsOf(file);
  const dom = new ReplayDom();
  for (const e of events) { if (e.timestamp - start > t) break; dom.apply(e); }
  return dom;
}

export interface InspectOptions {
  /** A step's number: the page when its element was picked. */
  step?: number;
  /** Or a time, in ms from the start. */
  at?: number;
  /** Only these elements (a simple selector), else the step's element, else the whole page. */
  selector?: string;
  /** Levels of parents to include around the element. Default 2. */
  around?: number;
  /** The longest HTML returned. Default 40,000 characters. */
  max?: number;
}

const fmt = (ms: number) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}.${String(Math.floor((ms % 1000) / 100))}`; };

/**
 * What an agent reads about a flow. Without a step or time: the timeline. With one: the
 * moments just before it, and the page's HTML then, around the step's element or a selector.
 */
export function inspectFlow(file: FlowFile, opts: InspectOptions = {}): string {
  if (!file.replay?.events?.length) return 'This flow has no replay: it was recorded as video only. Look at the video instead.';
  const timeline = flowTimeline(file);
  const steps = replaySteps(file);
  if (opts.step === undefined && opts.at === undefined && !opts.selector) {
    const lines = timeline.map((m) => `${fmt(m.t)}  ${m.text}${m.after?.length ? `\n${m.after.map((a) => `          ${a}`).join('\n')}` : ''}`);
    return [
      `Flow replay${file.flow?.page?.url ? ` starting on ${file.flow.page.url}` : ''}${file.flow?.durationMs ? `, ${fmt(file.flow.durationMs)} long` : ''}. Inputs are masked (*), so typed values show as stars.`,
      steps.length ? `Steps: ${steps.map((s) => `${s.step} at ${fmt(s.t)}`).join(', ')}. Pass a step to see the page's HTML at that moment.` : 'Pass a time (at, in ms) to see the page\'s HTML at that moment.',
      '',
      ...lines,
    ].join('\n');
  }
  const step = opts.step !== undefined ? steps.find((s) => s.step === opts.step) : undefined;
  if (opts.step !== undefined && !step) return `There is no step ${opts.step}. Steps: ${steps.map((s) => s.step).join(', ') || 'none'}.`;
  const t = step ? step.t : opts.at ?? (file.flow?.durationMs ?? Number.MAX_SAFE_INTEGER);
  const dom = domAt(file, t);
  if (!dom.root) return `The replay has no page yet at ${fmt(t)}.`;
  const sel = opts.selector ?? step?.selector;
  let html = '';
  let where = 'the whole page';
  if (sel) {
    const found = querySelectorAll(dom.root, sel);
    if (found === null) where = `the whole page (the selector ${sel} is beyond what this can match: use tag, #id, .class, [attr="value"], spaces and >)`;
    else if (!found.length) where = `the whole page (nothing matched ${sel} at that moment)`;
    else {
      const around = opts.around ?? 2;
      const shown = found.slice(0, 5).map((n) => { let a = n; for (let i = 0; i < around && a.parent?.tag; i++) a = a.parent; return a; });
      html = [...new Set(shown)].map((n) => toHtml(n)).join('\n');
      where = `${found.length} element${found.length === 1 ? '' : 's'} matching ${sel}${found.length > 5 ? ' (first 5)' : ''}, with ${around} level${around === 1 ? '' : 's'} of parents`;
    }
  }
  if (!html) {
    const body = querySelectorAll(dom.root, 'body')?.[0] ?? dom.root;
    html = toHtml(body);
  }
  const max = opts.max ?? 40_000;
  if (html.length > max) html = `${html.slice(0, max)}\n… (cut at ${max} characters: pass a selector to see less)`;
  const before = timeline.filter((m) => m.t <= t && m.t > t - 10_000).slice(-8);
  return [
    `${step ? `Step ${step.step}${step.comment ? `: ${clip(step.comment.replace(/\s+/g, ' '), 200)}` : ''}` : 'Moment'} at ${fmt(t)}, on ${dom.url || file.flow?.page?.url || 'the page'}.`,
    before.length ? `\nJust before:\n${before.map((m) => `${fmt(m.t)}  ${m.text}${m.after?.length ? `\n${m.after.map((a) => `          ${a}`).join('\n')}` : ''}`).join('\n')}` : '',
    `\nHTML of ${where} (scripts, styles and SVG paths left out):\n`,
    html,
  ].join('\n');
}

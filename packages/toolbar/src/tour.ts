// Guided tours: a card beside one part of the UI at a time, with the rest dimmed, and
// Back / Next / Skip. Used by the toolbar (inside its shadow root) and by the extension's
// side panel and settings page. The styles use the host's colour variables (--surface, --fg,
// --accent…), with fallbacks, so the card matches wherever it's shown.

export interface TourStep {
  /** What the step points at. Looked up again on every redraw, since hosts re-render. None: a centred card. */
  target?: () => Element | null | undefined;
  title: string;
  body: string;
  /** Short extra lines, shown as a list under the text. */
  tips?: string[];
  /** Skipped when its target isn't there once `enter` has run (e.g. no Flow button on Firefox). */
  optional?: boolean;
  /** Runs before the step shows, e.g. to open the page or panel it points into. Awaited. */
  enter?(): void | Promise<void>;
}

export interface TourOptions {
  /** Where the overlay goes: a shadow root's container or a page's body. */
  container: HTMLElement;
  /** Names the tour for screen readers, e.g. "Toolbar tour". */
  label: string;
  steps: TourStep[];
  /** `finished`: the user went through to the end, rather than skipping or closing. */
  onEnd?(finished: boolean): void;
  /** The last step's button. Default "Done". */
  doneLabel?: string;
  /** Offered on the last step beside Done, e.g. the tour of the next part of the product. */
  next?: { label: string; run(): void };
}

export interface Tour {
  /** Ends the tour as skipped. */
  stop(): void;
}

export const TOUR_CSS = /* css */ `
.tour { position: fixed; inset: 0; z-index: 2147483647; pointer-events: auto; }
.tour-spot {
  position: fixed; border-radius: 10px; pointer-events: none;
  box-shadow: 0 0 0 3px var(--accent, #6457f9), 0 0 0 100vmax rgba(8, 8, 14, 0.52);
  transition: left 0.22s var(--ease-out, ease), top 0.22s var(--ease-out, ease), width 0.22s var(--ease-out, ease), height 0.22s var(--ease-out, ease);
}
.tour-spot.none { left: 50% !important; top: 50% !important; width: 0 !important; height: 0 !important; box-shadow: 0 0 0 100vmax rgba(8, 8, 14, 0.52); }
.tour-card {
  position: fixed; width: min(320px, calc(100vw - 24px)); display: grid; gap: 8px; padding: 14px 16px 12px;
  background: var(--solid, var(--surface, #fff)); color: var(--fg, #111114); border: 1px solid var(--line-strong, rgba(0,0,0,0.14));
  border-radius: 12px; box-shadow: 0 12px 40px -8px rgba(0, 0, 0, 0.45);
  font: 13px/1.5 "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; letter-spacing: -0.005em; text-align: left;
  animation: tour-in 0.18s ease-out;
}
.tour-card:focus { outline: none; }
.tour-card .tour-step { font-size: 11px; font-weight: 600; letter-spacing: 0.05em; text-transform: uppercase; color: var(--accent, #6457f9); }
.tour-card h2 { margin: 0; font-size: 15px; font-weight: 600; line-height: 1.3; color: inherit; }
.tour-card p { margin: 0; color: var(--muted, #6e6e7a); }
.tour-card ul { margin: 0; padding-left: 18px; display: grid; gap: 3px; color: var(--muted, #6e6e7a); }
.tour-card { overflow: hidden; }
.tour-card .tour-progress { position: absolute; left: 0; right: 0; top: 0; height: 3px; background: var(--line, rgba(0,0,0,0.08)); }
.tour-card .tour-progress i { display: block; height: 100%; background: var(--accent, #6457f9); transition: width 0.2s ease-out; }
.tour-card .tour-row { display: flex; align-items: center; gap: 6px; margin-top: 4px; }
.tour-card .tour-row .grow { flex: 1; }
.tour-card button {
  display: inline-flex; align-items: center; height: 28px; padding: 0 11px; border-radius: 8px; cursor: pointer;
  font: inherit; font-weight: 500; font-size: 12px; border: 1px solid var(--line-strong, rgba(0,0,0,0.14));
  background: transparent; color: inherit;
}
.tour-card button:hover { background: var(--hover, var(--raised, rgba(0,0,0,0.05))); }
.tour-card button.primary { background: var(--accent, #6457f9); border-color: transparent; color: var(--accent-fg, #fff); }
.tour-card button.primary:hover { background: var(--accent-hi, #7d72ff); }
.tour-card button.skip { border-color: transparent; color: var(--muted, #6e6e7a); padding: 0 6px; }
.tour-card button:focus-visible { outline: 2px solid var(--accent, #6457f9); outline-offset: 2px; }
@keyframes tour-in { from { opacity: 0; translate: 0 4px; } }
@media (prefers-reduced-motion: reduce) { .tour-spot { transition: none; } .tour-card { animation: none; } }
`;

const GAP = 10;
const PAD = 4;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Where the card goes: below the target, else above, else beside it; centred when there's no target. */
export function placeCard(card: { width: number; height: number }, target: DOMRect | null, view: { width: number; height: number }): { left: number; top: number } {
  const clampX = (x: number) => Math.min(Math.max(12, x), Math.max(12, view.width - card.width - 12));
  const clampY = (y: number) => Math.min(Math.max(12, y), Math.max(12, view.height - card.height - 12));
  if (!target) return { left: clampX((view.width - card.width) / 2), top: clampY((view.height - card.height) / 2) };
  const x = clampX(target.left + target.width / 2 - card.width / 2);
  if (target.bottom + GAP + card.height <= view.height - 12) return { left: x, top: target.bottom + GAP };
  if (target.top - GAP - card.height >= 12) return { left: x, top: target.top - GAP - card.height };
  const y = clampY(target.top + target.height / 2 - card.height / 2);
  if (target.right + GAP + card.width <= view.width - 12) return { left: target.right + GAP, top: y };
  if (target.left - GAP - card.width >= 12) return { left: target.left - GAP - card.width, top: y };
  // A big target (a whole panel): the corner that covers the least of it.
  const corners = [
    { left: view.width - card.width - 12, top: view.height - card.height - 12 },
    { left: view.width - card.width - 12, top: 12 },
    { left: 12, top: view.height - card.height - 12 },
    { left: 12, top: 12 },
  ].map((c) => ({ left: Math.max(12, c.left), top: Math.max(12, c.top) }));
  const overlap = (c: { left: number; top: number }) =>
    Math.max(0, Math.min(c.left + card.width, target.right) - Math.max(c.left, target.left)) *
    Math.max(0, Math.min(c.top + card.height, target.bottom) - Math.max(c.top, target.top));
  return corners.reduce((best, c) => (overlap(c) < overlap(best) ? c : best));
}

let running: { end(finished: boolean): void } | null = null;

/** Starts a tour; one at a time, so starting another ends the one showing. */
export function startTour(opts: TourOptions): Tour {
  running?.end(false);
  const steps = opts.steps;
  const root = opts.container;
  if (!root.ownerDocument.getElementById('agentic-ui-tour-css') && !root.querySelector('style[data-tour]')) {
    const style = el('style');
    style.dataset.tour = '';
    style.textContent = TOUR_CSS;
    // Pages get it once in <head>; a shadow root's container gets its own.
    if (root.getRootNode() instanceof ShadowRoot) root.append(style);
    else { style.id = 'agentic-ui-tour-css'; root.ownerDocument.head.append(style); }
  }
  const overlay = el('div', 'tour');
  const spot = el('div', 'tour-spot none');
  const card = el('div', 'tour-card');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-modal', 'true');
  card.setAttribute('aria-label', opts.label);
  card.tabIndex = -1;
  overlay.append(spot, card);
  // Clicks on the dimmed page do nothing; the tour is ended with Skip, Escape or Done.
  for (const type of ['pointerdown', 'mousedown', 'click']) overlay.addEventListener(type, (e) => { if (!card.contains(e.target as Node)) { e.preventDefault(); e.stopPropagation(); } });
  root.append(overlay);

  let i = 0;
  let frame = 0;
  let ended = false;

  const position = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const t = steps[i]?.target?.();
      const r = t && t.isConnected ? t.getBoundingClientRect() : null;
      // Only the part on screen: a tall panel's spotlight stops at the window's edges.
      const clip = r && r.width + r.height > 0
        ? new DOMRect(Math.max(0, r.left), Math.max(0, r.top), Math.min(innerWidth, r.right) - Math.max(0, r.left), Math.min(innerHeight, r.bottom) - Math.max(0, r.top))
        : null;
      const shown = clip && clip.width > 0 && clip.height > 0 ? clip : null;
      if (shown) {
        spot.classList.remove('none');
        Object.assign(spot.style, { left: `${shown.left - PAD}px`, top: `${shown.top - PAD}px`, width: `${shown.width + PAD * 2}px`, height: `${shown.height + PAD * 2}px` });
      } else spot.classList.add('none');
      const pad = shown ? new DOMRect(shown.left - PAD, shown.top - PAD, shown.width + PAD * 2, shown.height + PAD * 2) : null;
      const { left, top } = placeCard({ width: card.offsetWidth, height: card.offsetHeight }, pad, { width: innerWidth, height: innerHeight });
      Object.assign(card.style, { left: `${left}px`, top: `${top}px` });
    });
  };

  let showing = 0;
  /** Shows step i, after its `enter`; a missing optional target skips on in the direction of travel. */
  const show = async (dir: 1 | -1 = 1): Promise<void> => {
    const run = ++showing;
    for (;;) {
      const s = steps[i]!;
      try { await s.enter?.(); } catch { /* still show it */ }
      if (run !== showing || ended) return;
      // Pages draw after their enter resolves: give them a frame.
      if (s.enter) await new Promise((r) => setTimeout(r, 60));
      if (run !== showing || ended) return;
      if (!s.optional || s.target?.()) break;
      const n = i + dir;
      if (n < 0 || n >= steps.length) { if (dir === 1) { end(true); return; } dir = 1; continue; }
      i = n;
    }
    const s = steps[i]!;
    const last = i === steps.length - 1;
    const title = el('h2', undefined, s.title);
    title.id = `tour-title-${i}`;
    const back = el('button', undefined, 'Back');
    back.type = 'button';
    back.dataset.tour = 'back';
    back.hidden = i === 0;
    back.onclick = () => go(i - 1);
    const next = el('button', 'primary', last ? (opts.doneLabel ?? 'Done') : 'Next');
    next.type = 'button';
    next.dataset.tour = last ? 'done' : 'next';
    next.onclick = () => (last ? end(true) : go(i + 1));
    const skip = el('button', 'skip', 'Skip tour');
    skip.type = 'button';
    skip.dataset.tour = 'skip';
    skip.hidden = last;
    skip.onclick = () => end(false);
    const kids: Node[] = [el('div', 'tour-step', steps.length > 1 ? `${i + 1} of ${steps.length}` : opts.label), title, el('p', undefined, s.body)];
    if (s.tips?.length) { const ul = el('ul'); for (const t of s.tips) ul.append(el('li', undefined, t)); kids.push(ul); }
    const row = el('div', 'tour-row');
    const progress = el('div', 'tour-progress');
    progress.setAttribute('aria-hidden', 'true');
    const bar = el('i');
    bar.style.width = `${((i + 1) / steps.length) * 100}%`;
    progress.append(bar);
    let onward: HTMLButtonElement | null = null;
    if (last && opts.next) {
      // Done becomes the quiet choice; going on to the next tour is the main one.
      next.className = '';
      onward = el('button', 'primary', opts.next.label);
      onward.type = 'button';
      onward.dataset.tour = 'next-tour';
      const go = opts.next.run;
      // The next tour starts first (a user gesture some hosts need, e.g. opening a side panel), then this one ends.
      onward.onclick = () => { go(); end(true); };
    }
    row.append(skip, el('span', 'grow'), back, next, ...(onward ? [onward] : []));
    kids.push(row);
    card.replaceChildren(progress, ...kids);
    card.setAttribute('aria-labelledby', title.id);
    const t = s.target?.();
    if (t && t.isConnected) t.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    position();
    (onward ?? next).focus({ preventScroll: true });
  };

  const go = (n: number) => { if (n >= 0 && n < steps.length) { const dir = n < i ? -1 : 1; i = n; void show(dir); } };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') end(false);
    else if (e.key === 'ArrowRight') { if (i < steps.length - 1) go(i + 1); }
    else if (e.key === 'ArrowLeft') go(i - 1);
    else if (e.key === 'Tab') {
      // Focus stays in the card.
      const focusable = [...card.querySelectorAll<HTMLButtonElement>('button:not([hidden])')];
      const active = (card.getRootNode() as Document | ShadowRoot).activeElement;
      const at = focusable.indexOf(active as HTMLButtonElement);
      const to = e.shiftKey ? (at <= 0 ? focusable.length - 1 : at - 1) : (at + 1) % focusable.length;
      focusable[to]?.focus();
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };
  card.addEventListener('keydown', onKey);
  // Keys pressed while focus slipped out of the card (e.g. a click on the page) still drive the tour.
  const onWindowKey = (e: KeyboardEvent) => { if (!e.composedPath().includes(card)) onKey(e); };
  window.addEventListener('keydown', onWindowKey, true);
  addEventListener('resize', position);
  addEventListener('scroll', position, { capture: true, passive: true });
  const tick = setInterval(position, 400);

  function end(finished: boolean): void {
    if (ended) return;
    ended = true;
    if (running === handle) running = null;
    cancelAnimationFrame(frame);
    clearInterval(tick);
    window.removeEventListener('keydown', onWindowKey, true);
    removeEventListener('resize', position);
    removeEventListener('scroll', position, { capture: true });
    overlay.remove();
    opts.onEnd?.(finished);
  }
  const handle = { end };
  running = handle;

  if (steps.length) void show();
  else end(true);
  return { stop: () => end(false) };
}

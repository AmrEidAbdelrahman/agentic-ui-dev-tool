// Small DOM helpers and styles for the extension's own pages (side panel, options).

type Child = Node | string | number | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(typeof c === 'number' ? String(c) : c);
  return el;
}

export function clear(el: Element): void {
  el.replaceChildren();
}

/** Shows a result line, green or red. */
export function status(el: HTMLElement, text: string, ok: boolean): void {
  el.textContent = text;
  el.className = `status ${ok ? 'ok' : 'error'}`;
}

export const CSS = /* css */ `
:root {
  --bg: #f6f6f8; --surface: #ffffff; --raised: #f0f0f4; --fg: #111114; --muted: #6e6e7a; --faint: #a3a3ad;
  --line: rgba(17, 17, 20, 0.1); --line-strong: rgba(17, 17, 20, 0.18);
  --accent: #6457f9; --accent-hi: #5145e6; --accent-soft: rgba(100, 87, 249, 0.12); --accent-fg: #fff;
  --ok: #059669; --warn: #b45309; --danger: #dc2626; --pending: #f59e0b;
  --mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #111114; --surface: #1a1a1f; --raised: #23232a; --fg: #f3f3f6; --muted: #9b9ba8; --faint: #66666f;
    --line: rgba(255, 255, 255, 0.08); --line-strong: rgba(255, 255, 255, 0.16);
    --accent: #7b6fff; --accent-hi: #9489ff; --accent-soft: rgba(123, 111, 255, 0.18);
    --ok: #34d399; --warn: #fbbf24; --danger: #f87171;
    color-scheme: dark;
  }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 13px/1.5 "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; -webkit-font-smoothing: antialiased; }
h1 { font-size: 17px; margin: 0; letter-spacing: -0.01em; }
h2 { font-size: 14px; margin: 0 0 10px; }
h3 { font-size: 12px; margin: 16px 0 8px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; font-weight: 600; }
p { margin: 0 0 10px; }
a { color: var(--accent); }
code { font-family: var(--mono); font-size: 12px; background: var(--raised); padding: 1px 5px; border-radius: 5px; }
.muted { color: var(--muted); }
.small { font-size: 12px; }
.card { background: var(--surface); border: 1px solid var(--line); border-radius: 12px; padding: 16px; }
.stack { display: grid; gap: 12px; }
.row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.spacer { flex: 1; }
.btn {
  display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 12px; border-radius: 8px; border: 1px solid var(--line-strong);
  background: var(--surface); color: var(--fg); font: inherit; font-weight: 500; cursor: pointer; white-space: nowrap;
}
.btn:hover:not(:disabled) { background: var(--raised); }
.btn:disabled { opacity: 0.5; cursor: default; }
.btn.primary { background: var(--accent); border-color: transparent; color: var(--accent-fg); }
.btn.primary:hover:not(:disabled) { background: var(--accent-hi); }
.btn.danger { color: var(--danger); }
.btn.sm { height: 26px; padding: 0 9px; font-size: 12px; }
.btn.ghost { border-color: transparent; background: transparent; }
.field { display: grid; gap: 4px; }
.field > span:first-child, .field > label { font-weight: 500; }
.field .help { color: var(--muted); font-size: 12px; }
.field .error { color: var(--danger); font-size: 12px; }
.field.invalid input, .field.invalid select { border-color: var(--danger); }
input[type=text], input[type=password], input[type=url], input[type=email], select, textarea {
  width: 100%; min-height: 32px; padding: 6px 10px; border-radius: 8px; border: 1px solid var(--line-strong);
  background: var(--surface); color: var(--fg); font: inherit;
}
textarea { resize: vertical; min-height: 54px; }
input:focus, select:focus, textarea:focus, .btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.check { display: flex; gap: 8px; align-items: flex-start; }
.check input { margin-top: 3px; }
.badge { display: inline-block; padding: 0 7px; border-radius: 999px; font-size: 10.5px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; border: 1px solid var(--line-strong); color: var(--muted); }
.badge.env-staging { background: var(--pending); color: #1a1206; border-color: transparent; }
.badge.env-prod { background: var(--danger); color: #fff; border-color: transparent; }
.status { font-size: 12px; }
.status.ok { color: var(--ok); }
.status.error { color: var(--danger); }
.key { font-family: var(--mono); font-weight: 600; }
.flash { animation: flash 1.2s ease-out; }
@keyframes flash { from { box-shadow: 0 0 0 3px var(--accent); } to { box-shadow: 0 0 0 3px transparent; } }
@media (prefers-reduced-motion: reduce) { .flash { animation: none; } }
`;

export function injectCss(): void {
  document.head.append(h('style', {}, CSS));
}

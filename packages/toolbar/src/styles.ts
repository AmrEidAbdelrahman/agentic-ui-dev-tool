export const CSS = /* css */ `
:host { all: initial; }
* { box-sizing: border-box; }
/* Dark is the default; light applies via data-theme="light", or "system" on a light OS. */
.root {
  --surface: rgba(22, 22, 26, 0.94); --solid: #17171b; --raised: #202026;
  --fg: #f3f3f6; --muted: #9b9ba8; --faint: #66666f;
  --line: rgba(255, 255, 255, 0.08); --line-strong: rgba(255, 255, 255, 0.14); --hover: rgba(255, 255, 255, 0.07);
  --accent: #7b6fff; --accent-hi: #9489ff; --accent-fg: #ffffff;
  --accent-soft: rgba(123, 111, 255, 0.18); --accent-ring: rgba(123, 111, 255, 0.45);
  --pending: #f59e0b; --ack: #0ea5e9; --resolved: #10b981; --dismissed: #9ca3af; --danger: #ef4444;
  --shadow: 0 0 0 0.5px rgba(255, 255, 255, 0.06), 0 2px 4px rgba(0, 0, 0, 0.3), 0 16px 40px -8px rgba(0, 0, 0, 0.6);
  --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.4), 0 4px 12px -2px rgba(0, 0, 0, 0.4);
  --highlight: inset 0 1px 0 rgba(255, 255, 255, 0.06);
  --ease: cubic-bezier(0.2, 0.9, 0.3, 1.1); --ease-out: cubic-bezier(0.16, 1, 0.3, 1);
  --mono: ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace;
  color-scheme: dark;
  /* What marks the page (pins, highlights, selections). The user can pick its colour; the toolbar keeps --accent. */
  --mark: var(--accent);
  /* Pins of notes made on a linked site. */
  --linked: #0e8f9b;
  position: fixed; inset: 0; pointer-events: none; z-index: 2147483647;
  font: 13px/1.45 "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--fg);
  -webkit-font-smoothing: antialiased; letter-spacing: -0.005em;
}
.root[data-theme="light"] {
  --surface: rgba(255, 255, 255, 0.9); --solid: #ffffff; --raised: #f6f6f8;
  --fg: #111114; --muted: #6e6e7a; --faint: #a3a3ad;
  --line: rgba(17, 17, 20, 0.08); --line-strong: rgba(17, 17, 20, 0.14); --hover: rgba(17, 17, 20, 0.05);
  --accent: #6457f9; --accent-hi: #7d72ff;
  --accent-soft: rgba(100, 87, 249, 0.12); --accent-ring: rgba(100, 87, 249, 0.35);
  --shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.06), 0 2px 4px rgba(0, 0, 0, 0.04), 0 12px 32px -6px rgba(17, 17, 40, 0.18);
  --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.08), 0 2px 8px -2px rgba(17, 17, 40, 0.12);
  --highlight: inset 0 1px 0 rgba(255, 255, 255, 0.7);
  color-scheme: light;
}
@media (prefers-color-scheme: light) {
  .root[data-theme="system"] {
    --surface: rgba(255, 255, 255, 0.9); --solid: #ffffff; --raised: #f6f6f8;
    --fg: #111114; --muted: #6e6e7a; --faint: #a3a3ad;
    --line: rgba(17, 17, 20, 0.08); --line-strong: rgba(17, 17, 20, 0.14); --hover: rgba(17, 17, 20, 0.05);
    --accent: #6457f9; --accent-hi: #7d72ff;
    --accent-soft: rgba(100, 87, 249, 0.12); --accent-ring: rgba(100, 87, 249, 0.35);
    --shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.06), 0 2px 4px rgba(0, 0, 0, 0.04), 0 12px 32px -6px rgba(17, 17, 40, 0.18);
    --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.08), 0 2px 8px -2px rgba(17, 17, 40, 0.12);
    --highlight: inset 0 1px 0 rgba(255, 255, 255, 0.7);
    color-scheme: light;
  }
}
button { font: inherit; color: inherit; cursor: pointer; }
button:focus-visible, textarea:focus-visible, select:focus-visible, input:focus-visible {
  outline: none; box-shadow: 0 0 0 2px var(--solid), 0 0 0 4px var(--accent-ring);
}
svg { flex: none; display: block; }
[hidden] { display: none !important; }

.glass {
  background: var(--surface); border: 1px solid var(--line);
  -webkit-backdrop-filter: blur(20px) saturate(1.8); backdrop-filter: blur(20px) saturate(1.8);
  box-shadow: var(--shadow), var(--highlight);
}

@keyframes rise { from { opacity: 0; translate: 0 6px; scale: 0.97; } }
@keyframes drop { from { opacity: 0; translate: 0 -6px; scale: 0.97; } }
@keyframes pop { from { opacity: 0; scale: 0.96; } }
/* A new pin drops in with a little spring; a popover grows out of the point it aims at. */
@keyframes pin-in { 0% { opacity: 0; scale: 0.3; } 60% { opacity: 1; scale: 1.12; } 100% { scale: 1; } }
@keyframes grow { from { opacity: 0; scale: 0.92; } }
@keyframes waiting { 0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--pending) 55%, transparent); } 80%, 100% { box-shadow: 0 0 0 9px transparent; } }
@keyframes fade { from { opacity: 0; } }
@keyframes spin { to { rotate: 360deg; } }
@keyframes march { to { background-position: 16px 0, -16px 100%, 0 -16px, 100% 16px; } }

/* ---------- Dock & bar ---------- */
.dock { position: absolute; display: flex; flex-direction: column; gap: 10px; pointer-events: auto; }
.dock.bottom-right { right: 20px; bottom: 20px; align-items: flex-end; }
.dock.bottom-left { left: 20px; bottom: 20px; align-items: flex-start; }
.dock.top-right { right: 20px; top: 20px; align-items: flex-end; flex-direction: column-reverse; }
.dock.top-left { left: 20px; top: 20px; align-items: flex-start; flex-direction: column-reverse; }

.bar { display: flex; align-items: center; gap: 4px; padding: 5px; border-radius: 14px; }
/* The bar's buttons: rounded rectangles, icon and label, 12.5px. */
.bar .btn { border-radius: 9px; padding: 0 10px; font-size: 12.5px; }
.bar .btn.icon { padding: 0; }
.bar .btn.annotate.on { background: var(--accent); box-shadow: none; }
.bar .btn.annotate.on:hover { background: var(--accent-hi); }
.bar .btn.annotate.on svg { opacity: 1; }
.bar .count { background: var(--line-strong); color: var(--fg); font-size: 10.5px; }
/* Flow: red while recording, with a blinking dot and the time. */
.bar .btn.flow.rec { color: var(--danger); background: color-mix(in srgb, var(--danger) 12%, transparent); }
.bar .btn.flow.rec:hover:not(:disabled) { background: color-mix(in srgb, var(--danger) 20%, transparent); }
.bar .btn.flow.rec svg { opacity: 1; }
.bar .clock { font-variant-numeric: tabular-nums; font-weight: 600; min-width: 3.4ch; text-align: left; }
.rec-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--danger); animation: blink 1.2s ease-in-out infinite; }
@keyframes blink { 50% { opacity: 0.3; } }
/* What Flow records: the chevron next to it opens Video / Video + replay. */
.bar .btn.flow-menu { width: 22px; margin-left: -4px; }
.bar .btn.flow-menu svg { transform: rotate(90deg); }
.bar .btn.flow-menu.replay { color: var(--accent-hi); }
.bar .btn.flow-menu.replay svg { opacity: 1; }
.flow-modes { display: grid; gap: 4px; padding: 4px 6px 8px; }
.flow-mode { all: unset; box-sizing: border-box; display: grid; grid-template-columns: 16px 1fr; gap: 10px; padding: 9px 10px; border-radius: 10px; cursor: pointer; }
.flow-mode:hover { background: var(--hover); }
.flow-mode:focus-visible { outline: 2px solid var(--accent-ring); }
.flow-mode .radio { width: 12px; height: 12px; margin-top: 2px; border-radius: 50%; border: 1.5px solid var(--line-strong); }
.flow-mode.on .radio { border-color: var(--accent); background: radial-gradient(circle, var(--accent) 0 3.5px, transparent 4px); }
.flow-mode .title { display: block; font-weight: 600; font-size: 13px; }
.flow-mode .sub { display: block; color: var(--muted); font-size: 12px; line-height: 1.4; margin-top: 2px; }
@media (prefers-reduced-motion: reduce) { .rec-dot { animation: none; } }

/* Problems while recording: errors, warnings, failed requests. Grey at zero. */
.bar .btn.problem { padding: 0 7px; gap: 4px; color: var(--faint); font-variant-numeric: tabular-nums; font-size: 12px; }
.bar .btn.problem svg { opacity: 0.7; }
.bar .btn.problem.has { font-weight: 600; }
.bar .btn.problem.has svg { opacity: 1; }
.btn.problem.has.k-error, .problem-row.k-error svg { color: var(--danger); }
.btn.problem.has.k-warning, .problem-row.k-warning svg { color: var(--pending); }
.btn.problem.has.k-network, .problem-row.k-network svg { color: #f97316; }
.btn.problem.bump .n { animation: bump 0.5s var(--ease-out); }
@keyframes bump { 30% { scale: 1.45; } }
@media (prefers-reduced-motion: reduce) { .btn.problem.bump .n { animation: none; } }
.problem-tabs { display: flex; gap: 4px; padding: 8px 10px 4px; flex-wrap: wrap; }
.problem-tabs .count { margin-left: 2px; }
.problem-list { padding: 4px 6px 8px; }
.problem-row { display: grid; grid-template-columns: 34px 14px 1fr auto; gap: 8px; align-items: start; padding: 7px 10px; border-radius: 10px; }
.problem-row:hover { background: var(--hover); }
.problem-row .at { color: var(--faint); font-size: 11.5px; font-variant-numeric: tabular-nums; padding-top: 1px; }
.problem-row svg { margin-top: 2px; }
.problem-row .what { min-width: 0; }
.problem-row .msg { font-size: 12.5px; line-height: 1.4; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.problem-row .src { color: var(--muted); font: 11px/1.5 var(--mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.problem-row .times { color: var(--muted); font-size: 11.5px; font-variant-numeric: tabular-nums; }
/* A flow's step: its number in a red ring, so it reads apart from ordinary notes. */
.pin.step { box-shadow: 0 0 0 2.5px var(--danger), 0 3px 10px rgba(0, 0, 0, 0.25); }
.flow-steps { display: flex; gap: 8px; margin: 0; font-size: 12.5px; color: var(--muted); }
.flow-steps svg { flex: none; margin-top: 1px; }
.flow-problems { display: flex; gap: 8px; margin: 0; font-size: 12.5px; color: var(--muted); }
.flow-problems svg { flex: none; margin-top: 1px; color: var(--pending); }

/* The form for a recorded flow: title, description, send. */
.flow-form { max-height: min(520px, 80vh); }
.flow-form .panel-head h2 svg { color: var(--danger); }
.flow-form .panel-head .sub { margin-left: auto; color: var(--muted); font-size: 12px; font-weight: 500; font-variant-numeric: tabular-nums; }
.flow-body { display: grid; gap: 12px; padding: 14px 16px 16px; }
.flow-body .note { padding: 0; }
.flow-body label { display: grid; gap: 6px; }
.flow-body label > span { font-size: 12px; font-weight: 600; color: var(--muted); }
.flow-body input, .flow-body textarea {
  display: block; width: 100%; padding: 9px 12px; font: inherit; font-size: 13.5px; line-height: 1.5; color: inherit;
  background: var(--hover); border: 1px solid var(--line); border-radius: 10px; transition: border-color 0.15s, background-color 0.15s, box-shadow 0.15s;
}
.flow-body textarea { min-height: 96px; max-height: 240px; resize: vertical; }
.flow-body input::placeholder, .flow-body textarea::placeholder { color: var(--faint); }
.flow-body input:focus, .flow-body textarea:focus { outline: none; border-color: var(--accent); background: var(--solid); box-shadow: 0 0 0 3px var(--accent-soft); }
.flow-body input:disabled, .flow-body textarea:disabled { opacity: 0.6; }
.flow-warn, .flow-error, .flow-done { margin: 0; font-size: 12.5px; line-height: 1.45; }
.flow-warn { color: var(--muted); }
.flow-error { color: var(--danger); }
.flow-done { display: flex; gap: 8px; align-items: flex-start; }
.flow-done svg { flex: none; margin-top: 1px; color: var(--resolved); }
.flow-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.flow-actions a.btn { text-decoration: none; }
.flow-side { display: flex; gap: 2px; margin-left: -8px; }
.flow-sends { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; margin-left: auto; }
.flow-form .panel-foot { padding-left: 16px; flex-wrap: wrap; row-gap: 8px; }
button.link { border: 0; padding: 0; margin-left: 4px; background: none; font: inherit; color: var(--accent); cursor: pointer; text-decoration: underline; text-underline-offset: 2px; }
.bar .sep { height: 20px; margin: 0 2px; }
/* Narrow windows: icons only; each button keeps its name for screen readers and a tooltip. */
@media (max-width: 760px) { .bar .lbl { display: none; } .bar .btn:not(.icon) { padding: 0 9px; } }
.btn {
  position: relative; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  height: 32px; padding: 0 12px; border: 0; border-radius: 999px; background: transparent; white-space: nowrap;
  font-weight: 500; color: var(--fg);
  transition: background-color 0.15s, color 0.15s, opacity 0.15s, scale 0.12s var(--ease);
}
.btn svg { opacity: 0.85; }
.btn:hover:not(:disabled) { background: var(--hover); }
.btn:active:not(:disabled) { scale: 0.96; }
.btn:disabled { opacity: 0.4; cursor: default; }
.btn.icon { width: 32px; padding: 0; }
.btn.sm { height: 28px; padding: 0 10px; font-size: 12.5px; }
.btn.icon.sm { width: 26px; height: 26px; }
.btn.on { background: var(--accent-soft); color: var(--accent); }
.btn.on svg { opacity: 1; }
.btn.primary, .btn.annotate.on {
  background: linear-gradient(180deg, var(--accent-hi), var(--accent)); color: var(--accent-fg);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15), 0 4px 12px -2px var(--accent-ring), inset 0 1px 0 rgba(255, 255, 255, 0.22);
}
.btn.primary:hover:not(:disabled), .btn.annotate.on:hover { background: linear-gradient(180deg, var(--accent-hi), var(--accent-hi)); }
.btn.primary:disabled { box-shadow: none; }
.btn.ghost { color: var(--muted); }
.btn.ghost:hover:not(:disabled) { color: var(--fg); }
.btn.danger { color: var(--danger); }
.btn.danger:hover:not(:disabled) { background: color-mix(in srgb, var(--danger) 12%, transparent); }
.kbd {
  display: inline-flex; align-items: center; height: 20px; padding: 0 6px; border-radius: 6px;
  font: 500 11px/1 var(--mono); color: var(--muted); background: var(--hover); border: 1px solid var(--line);
}
.sep { width: 1px; height: 18px; background: var(--line-strong); margin: 0 4px; }
.count {
  min-width: 18px; height: 18px; padding: 0 5px; border-radius: 9px; font: 600 11px/18px var(--mono); text-align: center;
  background: var(--hover); color: var(--muted);
}
.spinner { width: 14px; height: 14px; border-radius: 50%; border: 2px solid currentColor; border-right-color: transparent; animation: spin 0.7s linear infinite; }

/* Tooltips on icon-only buttons */
.bar [data-tip]::after {
  content: attr(data-tip); position: absolute; left: 50%; bottom: calc(100% + 10px); translate: -50% 4px;
  padding: 4px 8px; border-radius: 7px; background: var(--fg); color: var(--solid); font-size: 11.5px; font-weight: 500;
  white-space: nowrap; pointer-events: none; opacity: 0; transition: opacity 0.12s, translate 0.12s var(--ease-out);
}
.dock.top-right .bar [data-tip]::after, .dock.top-left .bar [data-tip]::after { bottom: auto; top: calc(100% + 10px); translate: -50% -4px; }
.bar [data-tip]:hover::after { opacity: 1; translate: -50% 0; transition-delay: 0.35s; }
.bar [data-tip][aria-expanded="true"]::after { display: none; }

/* ---------- Panels ---------- */
.panel {
  width: 340px; max-height: min(460px, 70vh); overflow: auto; border-radius: 16px;
  animation: rise 0.22s var(--ease-out); transform-origin: bottom right; overscroll-behavior: contain;
  scrollbar-width: thin; scrollbar-color: var(--line-strong) transparent;
}
.dock.top-right .panel, .dock.top-left .panel { animation-name: drop; }
.panel-head {
  position: sticky; top: 0; z-index: 1; display: flex; align-items: center; gap: 8px; padding: 12px 12px 10px 16px;
  background: var(--surface); -webkit-backdrop-filter: blur(20px); backdrop-filter: blur(20px); border-bottom: 1px solid var(--line);
}
.panel-head h2 { margin: 0; flex: 1; font-size: 14px; font-weight: 600; letter-spacing: -0.01em; display: flex; align-items: center; gap: 8px; }
.panel-head h2 .count { font-weight: 500; }
.panel h3 {
  margin: 0; padding: 14px 16px 6px; font-size: 11px; font-weight: 600; color: var(--faint);
  text-transform: uppercase; letter-spacing: 0.06em;
}
.list { padding: 4px 6px 6px; }
.row {
  position: relative; display: flex; gap: 10px; align-items: flex-start; width: 100%; padding: 9px 10px;
  border-radius: 10px; transition: background-color 0.12s;
}
.row:hover { background: var(--hover); }
.row .num { flex: none; margin-top: 1px; }
.row .body { flex: 1; min-width: 0; border: 0; background: transparent; text-align: left; padding: 0; }
.row .body::before { content: ""; position: absolute; inset: 0; border-radius: inherit; }
.row .comment { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.row .meta { display: flex; align-items: center; gap: 6px; margin-top: 2px; color: var(--muted); font-size: 12px; min-width: 0; }
.row .meta span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row .meta .warn { color: var(--pending); flex: none; }
.row .del { position: relative; opacity: 0; color: var(--muted); }
.row:hover .del, .row .del:focus-visible { opacity: 1; }
.row .del:hover { color: var(--danger); }
.row.detached { opacity: 0.7; }
.dot { flex: none; width: 6px; height: 6px; border-radius: 50%; background: var(--accent); }
.empty { padding: 28px 24px; color: var(--muted); text-align: center; display: flex; flex-direction: column; align-items: center; gap: 10px; }
.empty .glyph { display: grid; place-items: center; width: 40px; height: 40px; border-radius: 12px; background: var(--accent-soft); color: var(--accent); }
.empty strong { color: var(--fg); font-weight: 600; }
.note { padding: 0 16px 6px; color: var(--muted); font-size: 12px; }
.panel-foot { position: sticky; bottom: 0; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 8px 8px 16px; border-top: 1px solid var(--line); background: var(--surface); -webkit-backdrop-filter: blur(20px); backdrop-filter: blur(20px); color: var(--faint); font-size: 12px; }

/* Settings */
/* Annotation colour: pin-shaped swatches, the chosen one ringed. */
.field.colors { flex-direction: column; align-items: stretch; gap: 8px; }
.swatches { display: flex; gap: 8px; flex-wrap: wrap; }
.swatch { width: 20px; height: 20px; padding: 0; border-radius: 10px 10px 10px 3px; border: 2px solid #fff; background: var(--c); box-shadow: 0 0 0 1px var(--line-strong); }
.swatch[aria-checked="true"] { box-shadow: 0 0 0 2px var(--solid), 0 0 0 4px var(--c); }
.swatch:focus-visible { box-shadow: 0 0 0 2px var(--solid), 0 0 0 4px var(--accent-ring); }
.field { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 7px 16px; min-height: 40px; }
.field > span, .field label > span:first-child { font-weight: 500; }
.field label { display: flex; align-items: center; justify-content: space-between; gap: 12px; width: 100%; cursor: pointer; }
.field .sub { display: flex; align-items: center; gap: 6px; color: var(--muted); font-size: 12px; font-weight: 400; margin-top: 1px; }
.field .sub .dot.ok { background: var(--resolved); box-shadow: 0 0 0 3px color-mix(in srgb, var(--resolved) 20%, transparent); }
.field .sub .dot.off { background: var(--danger); }
.select { position: relative; }
.select select {
  appearance: none; -webkit-appearance: none; font: inherit; font-weight: 500; color: inherit; cursor: pointer;
  height: 30px; padding: 0 30px 0 10px; border-radius: 9px; background: var(--hover); border: 1px solid var(--line);
}
.select select option { background: var(--solid); color: var(--fg); }
.select svg { position: absolute; right: 9px; top: 50%; translate: 0 -50%; pointer-events: none; color: var(--muted); rotate: 90deg; }
.keycap {
  height: 30px; padding: 0 10px; border-radius: 9px; border: 1px solid var(--line); background: var(--hover);
  font: 500 12px/1 var(--mono); transition: border-color 0.15s, background-color 0.15s;
}
.keycap:hover { border-color: var(--line-strong); }
.keycap.recording { border-color: var(--accent); background: var(--accent-soft); color: var(--accent); animation: pop 0.2s var(--ease); }
input[type="checkbox"].switch {
  appearance: none; -webkit-appearance: none; flex: none; position: relative; width: 36px; height: 22px; margin: 0;
  border-radius: 11px; background: var(--line-strong); cursor: pointer; transition: background-color 0.2s;
}
input[type="checkbox"].switch::after {
  content: ""; position: absolute; top: 2px; left: 2px; width: 18px; height: 18px; border-radius: 50%; background: #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25); transition: translate 0.22s var(--ease);
}
input[type="checkbox"].switch:checked { background: var(--accent); }
input[type="checkbox"].switch:checked::after { translate: 14px 0; }

/* ---------- Overlay ---------- */
.highlight {
  position: absolute; left: 0; top: 0; border: 1.5px solid var(--mark); background: color-mix(in srgb, var(--mark) 9%, transparent); border-radius: 6px; pointer-events: none;
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--mark) 12%, transparent), 0 8px 24px -8px color-mix(in srgb, var(--mark) 45%, transparent);
  transition: translate 0.09s var(--ease-out), width 0.09s var(--ease-out), height 0.09s var(--ease-out);
}
.selected { position: absolute; left: 0; top: 0; border: 1.5px dashed var(--mark); background: color-mix(in srgb, var(--mark) 6%, transparent); border-radius: 4px; pointer-events: none; }
.label {
  position: absolute; left: 0; top: 0; height: 20px; padding: 0 9px; border-radius: 999px; background: var(--mark); color: #fff;
  font: 600 11px/20px var(--mono); white-space: nowrap; pointer-events: none;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.25), 0 4px 12px -4px color-mix(in srgb, var(--mark) 70%, transparent);
}
.area {
  position: absolute; left: 0; top: 0; border-radius: 4px; background-color: color-mix(in srgb, var(--mark) 14%, transparent); pointer-events: none;
  background-image:
    linear-gradient(90deg, var(--mark) 50%, transparent 0), linear-gradient(90deg, var(--mark) 50%, transparent 0),
    linear-gradient(0deg, var(--mark) 50%, transparent 0), linear-gradient(0deg, var(--mark) 50%, transparent 0);
  background-repeat: repeat-x, repeat-x, repeat-y, repeat-y; background-size: 8px 1.5px, 8px 1.5px, 1.5px 8px, 1.5px 8px;
  background-position: 0 0, 0 100%, 0 0, 100% 0; animation: march 0.6s linear infinite;
}
.chip { display: flex; gap: 6px; align-items: center; padding: 5px 5px 5px 12px; border-radius: 999px; pointer-events: auto; animation: rise 0.2s var(--ease-out); }
.chip > svg { color: var(--mark); }
.chip > span { margin-right: 4px; color: var(--muted); }
.chip > span b { color: var(--fg); font-weight: 600; }

/* ---------- Text notes ---------- */
/* The words a text note is about: a soft highlight with an underline, stronger while its note is open. */
.mark {
  position: absolute; left: 0; top: 0; pointer-events: none; border-radius: 3px 2px 4px 2px;
  /* A highlighter stroke over the lower part of the line, slightly rough at the ends. */
  background: linear-gradient(to bottom, transparent 42%, color-mix(in srgb, var(--mark) 26%, transparent) 42%, color-mix(in srgb, var(--mark) 32%, transparent) 92%, transparent 92%);
  transition: background 0.2s;
}
.mark.on { background: color-mix(in srgb, var(--mark) 24%, transparent); box-shadow: inset 0 -2px 0 var(--mark); }
/* The Comment button over selected text. */
.ask {
  position: absolute; left: 0; top: 0; display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 12px 0 10px;
  border-radius: 999px; font-weight: 600; pointer-events: auto; animation: pop 0.15s var(--ease-out);
}
.ask svg { color: var(--mark); }
.ask:hover { background: var(--solid); }
@media (prefers-reduced-motion: reduce) { .ask { animation: none; } }

/* ---------- Pins ---------- */
.pin {
  --tone: var(--mark);
  position: absolute; left: 0; top: 0; width: 24px; height: 24px; padding: 0; border-radius: 12px 12px 12px 3px; border: 2px solid #fff;
  /* Lit from the top left, a shade deeper at the tip that points at the element. */
  background: linear-gradient(140deg, color-mix(in srgb, var(--tone), #fff 22%) 0%, var(--tone) 45%, color-mix(in srgb, var(--tone), #000 14%) 100%);
  color: #fff; font: 700 11px/1 var(--mono); font-variant-numeric: tabular-nums; text-shadow: 0 1px 1px rgba(0, 0, 0, 0.25);
  display: grid; place-items: center; pointer-events: auto;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.35), 0 1px 2px rgba(0, 0, 0, 0.3), 0 6px 14px -4px color-mix(in srgb, var(--tone) 70%, transparent);
  transition: scale 0.18s var(--ease), transform 0.18s var(--ease), box-shadow 0.18s;
  animation: pin-in 0.42s cubic-bezier(0.34, 1.56, 0.64, 1);
}
.pin:hover {
  scale: 1.12; transform: translateY(-1px);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.35), 0 1px 2px rgba(0, 0, 0, 0.3), 0 10px 22px -6px color-mix(in srgb, var(--tone) 85%, transparent);
}
/* A note made on a linked site (staging's, on localhost): its own colour while a draft, and a dashed rim always. */
.pin.linked { --tone: var(--linked); border-style: dashed; }
/* Status tints the pin; the gradient and glow follow. */
.pin.s-pending { --tone: var(--pending); animation: pin-in 0.42s cubic-bezier(0.34, 1.56, 0.64, 1), waiting 2.4s ease-out 0.5s infinite; }
.pin.s-acknowledged { --tone: var(--ack); }
.pin.s-resolved { --tone: var(--resolved); }
.pin.s-dismissed { --tone: var(--dismissed); }
/* Filed in a tracker: a small green dot on the shoulder. */
.pin.filed::after {
  content: ""; position: absolute; top: -4px; right: -4px; width: 9px; height: 9px; border-radius: 50%;
  background: var(--resolved); border: 2px solid #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3);
}
/* Claude is working on it: a ring turns around the pin. */
.pin.working::before {
  content: ""; position: absolute; inset: -6px; border-radius: 50%; pointer-events: none;
  border: 2px solid color-mix(in srgb, var(--tone) 22%, transparent); border-top-color: var(--tone); border-right-color: var(--tone);
  animation: spin 0.9s linear infinite;
}
/* Claude is waiting on the user: a question mark on the shoulder, and the pin calls for attention. */
.pin.asking { animation: pin-in 0.42s cubic-bezier(0.34, 1.56, 0.64, 1), asking 1.6s ease-out 0.4s infinite; }
.pin.asking::before {
  content: "?"; position: absolute; top: -7px; right: -7px; width: 15px; height: 15px; border-radius: 50%;
  display: grid; place-items: center; font: 800 10px/1 system-ui, sans-serif; color: #1a1206; text-shadow: none;
  background: var(--pending); border: 2px solid #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3);
}
@keyframes asking {
  0% { box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.35), 0 0 0 0 color-mix(in srgb, var(--pending) 65%, transparent); }
  100% { box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.35), 0 0 0 10px transparent; }
}
@media (prefers-reduced-motion: reduce) {
  .pin, .pin.s-pending, .pin.asking { animation: none; } .pin:hover { transform: none; }
  /* Still shows work in progress, without motion: a dashed ring. */
  .pin.working::before { animation: none; border-style: dashed; border-color: var(--tone); }
}
/* The element (or words) a hovered pin is about. */
.focus {
  position: absolute; left: 0; top: 0; pointer-events: none; border-radius: 7px;
  border: 1.5px solid color-mix(in srgb, var(--mark) 85%, transparent);
  box-shadow: 0 0 0 5px color-mix(in srgb, var(--mark) 14%, transparent);
  animation: fade 0.15s ease-out;
}
.num { width: 22px; height: 22px; border-radius: 7px; background: var(--accent); color: #fff; font: 700 11px/1 var(--mono); display: grid; place-items: center; }
:not(.pin).s-pending { background: var(--pending); }
:not(.pin).s-acknowledged { background: var(--ack); }
:not(.pin).s-resolved { background: var(--resolved); }
:not(.pin).s-dismissed { background: var(--dismissed); }

/* ---------- Popover ---------- */
.popover {
  --tail-x: 24px;
  position: absolute; left: 0; top: 0; width: 340px; padding: 6px; border-radius: 16px; pointer-events: auto;
  transform-origin: var(--tail-x) top; animation: grow 0.22s var(--ease-out);
}
.popover.above { transform-origin: var(--tail-x) bottom; }
/* The pointer at the element: a small rotated square in the card's own colours. */
.popover::before {
  content: ""; position: absolute; left: calc(var(--tail-x) - 7px); top: -7px; width: 13px; height: 13px; rotate: 45deg;
  background: var(--surface); border: 1px solid var(--line); border-right: 0; border-bottom: 0; border-radius: 3px 0 0 0;
  -webkit-backdrop-filter: blur(20px) saturate(1.8); backdrop-filter: blur(20px) saturate(1.8);
}
.popover.above::before { top: auto; bottom: -7px; rotate: 225deg; }
.popover.centered::before { display: none; }
.popover.docked { transform-origin: right center; animation: grow 0.22s var(--ease-out); }
@media (prefers-reduced-motion: reduce) { .popover { animation: none; } }
.popover .head { display: flex; align-items: flex-start; gap: 10px; padding: 8px 8px 10px; }
.popover .kind { flex: none; display: grid; place-items: center; width: 30px; height: 30px; border-radius: 9px; background: color-mix(in srgb, var(--mark) 16%, transparent); color: var(--mark); }
/* A saved note's header carries a small copy of its pin. */
.popover .kind.pinned {
  --tone: var(--mark); width: 26px; height: 26px; margin: 2px 2px 0; border-radius: 13px 13px 13px 4px; color: #fff; font: 700 11.5px/1 var(--mono);
  background: linear-gradient(140deg, color-mix(in srgb, var(--tone), #fff 22%), var(--tone) 45%, color-mix(in srgb, var(--tone), #000 14%));
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.35), 0 4px 10px -4px color-mix(in srgb, var(--tone) 80%, transparent);
}
.popover .kind.pinned.s-pending { --tone: var(--pending); }
.popover .kind.pinned.s-acknowledged { --tone: var(--ack); }
.popover .kind.pinned.s-resolved { --tone: var(--resolved); }
.popover .kind.pinned.s-dismissed { --tone: var(--dismissed); }
.popover .titles { flex: 1; min-width: 0; }
.popover .title { font-weight: 600; font-size: 13.5px; letter-spacing: -0.015em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.popover .sub { color: var(--muted); font: 11.5px/1.5 var(--mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.popover .status {
  flex: none; display: inline-flex; align-items: center; gap: 6px; height: 22px; padding: 0 8px; border-radius: 999px;
  font-size: 11.5px; font-weight: 500; color: var(--muted); background: var(--hover);
}
.popover .status i { width: 7px; height: 7px; border-radius: 50%; background: var(--mark); }
.popover .status i.s-pending { background: var(--pending); }
.popover .status i.s-acknowledged { background: var(--ack); }
.popover .status i.s-resolved { background: var(--resolved); }
.popover .status i.s-dismissed { background: var(--dismissed); }
.compose { position: relative; }
.popover textarea {
  display: block; width: 100%; min-height: 88px; max-height: 240px; resize: vertical; padding: 11px 13px 28px; font: inherit; font-size: 13.5px; line-height: 1.55; color: inherit;
  background: var(--hover); border: 1px solid var(--line); border-radius: 12px; transition: border-color 0.15s, background-color 0.15s, box-shadow 0.15s;
}
.popover textarea::placeholder { color: var(--faint); }
.popover textarea:focus { outline: none; border-color: var(--mark); background: var(--solid); box-shadow: 0 0 0 3px color-mix(in srgb, var(--mark) 18%, transparent); }
.popover textarea[readonly] { min-height: 0; padding-bottom: 10px; background: transparent; border-color: transparent; resize: none; }
.compose .hint { position: absolute; right: 10px; bottom: 7px; display: flex; gap: 4px; align-items: center; color: var(--faint); font-size: 11px; pointer-events: none; }
.compose .hint .kbd { height: 17px; padding: 0 4px; font-size: 10.5px; }
/*
 * A teammate's issue: outlined, labelled with its issue number, so it reads as someone else's.
 * Its look says who has it: free to pick (dashed), picked by a teammate (blue, with their
 * initials), picked by the user (filled, with theirs), done (faded, with a check).
 */
/* Several notes on one spot: a round badge with their count, as a small stack. Clicking it opens the stack. */
.pin.cluster {
  border-radius: 50%; font-size: 11.5px;
  box-shadow: 3px -3px 0 -1px color-mix(in srgb, var(--tone), #fff 35%), 3px -3px 0 1px #fff,
    inset 0 1px 0 rgba(255, 255, 255, 0.35), 0 1px 2px rgba(0, 0, 0, 0.3), 0 6px 14px -4px color-mix(in srgb, var(--tone) 70%, transparent);
}
.pin.cluster:hover { scale: 1.12; }
.pin.team {
  width: auto; min-width: 24px; padding: 0 7px; display: inline-flex; align-items: center; gap: 4px;
  background: var(--solid); color: var(--fg); border-color: var(--tone); text-shadow: none;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3), 0 6px 14px -6px color-mix(in srgb, var(--tone) 60%, transparent);
}
.pin.team[data-who], .pin.team.done { padding-left: 2px; }
.pin.team[data-who]::before, .pin.team.done::before {
  content: attr(data-who); flex: none; width: 16px; height: 16px; border-radius: 50%; display: grid; place-items: center;
  font: 700 8px/1 system-ui, sans-serif; letter-spacing: -0.02em; color: #fff; background: var(--tone);
}
.pin.team.free { color: var(--mark); border-style: dashed; }
.pin.team.taken { --tone: var(--ack); }
.pin.team.mine {
  color: #fff; border-color: #fff; text-shadow: 0 1px 1px rgba(0, 0, 0, 0.25);
  background: linear-gradient(140deg, color-mix(in srgb, var(--tone), #fff 22%) 0%, var(--tone) 45%, color-mix(in srgb, var(--tone), #000 14%) 100%);
}
.pin.team.mine[data-who]::before { background: #fff; color: var(--tone); }
.pin.team.done { --tone: var(--resolved); opacity: 0.6; }
.pin.team.done::before { content: "✓"; font-size: 10px; }
.pin.team.done:hover { opacity: 1; }
/* Deployed, waiting for its reporter: amber. The reporter's own get a ring, as theirs to check. */
.pin.team.review, .pin.review { --tone: var(--pending); }
.pin.review.check:not(.team) { box-shadow: 0 0 0 3px color-mix(in srgb, var(--pending) 35%, transparent), 0 6px 14px -6px color-mix(in srgb, var(--pending) 60%, transparent); }
.popover .team-flow { display: grid; gap: 4px; margin: 4px 0 2px; }
.pin.team.review.check { box-shadow: 0 0 0 3px color-mix(in srgb, var(--pending) 35%, transparent), 0 6px 14px -6px color-mix(in srgb, var(--pending) 60%, transparent); }
.popover textarea.team-reason { margin: 4px 8px; width: calc(100% - 16px); }
.popover .kind.team { background: var(--hover); color: var(--muted); }
.popover .team-who { color: var(--fg); font-weight: 600; }
.popover .team-comment { padding: 2px 8px 10px; font-size: 13.5px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
.popover .team-lines { display: grid; gap: 2px; margin: 0 8px 4px; padding: 8px 10px; border-radius: 9px; background: var(--hover); color: var(--muted); font-size: 12px; }
.popover .team-lines b { color: var(--fg); font-family: var(--mono); }
.popover a.btn { text-decoration: none; }
.popover .team-hint { margin: 2px 8px 4px; color: var(--muted); font-size: 12px; line-height: 1.45; }
.pin-key {
  position: absolute; top: 0; left: 0; pointer-events: auto; display: inline-flex; align-items: center; gap: 5px; padding: 1px 8px 1px 6px; border-radius: 999px;
  font: 600 10.5px/1.6 var(--mono); color: var(--fg); background: var(--solid); border: 1px solid var(--line-strong);
  box-shadow: var(--shadow-sm); text-decoration: none; white-space: nowrap; animation: fade 0.2s ease-out;
}
.pin-key::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--resolved); }
.pin-key:hover { color: var(--mark); border-color: var(--mark); }
.popover .shot { display: grid; gap: 6px; margin: 8px 0 0; }
.popover .shot-view {
  display: block; width: 100%; height: 150px; padding: 0; border-radius: 9px; border: 1px solid var(--line);
  background-color: var(--raised); background-repeat: no-repeat; cursor: zoom-in;
}
.popover .shot-view:focus-visible { outline: 2px solid var(--accent-ring); outline-offset: 2px; }
.popover .shot .btn { justify-self: start; }
.popover .shot-more { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
.popover .shot-more .shot-view { height: 52px; border-radius: 8px; }
.popover .note-fields { display: grid; gap: 8px; margin: 10px 0 0; padding: 10px 12px; border-radius: 11px; background: var(--hover); }
.popover .nf-select { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 4px 10px; font-size: 12.5px; color: var(--muted); }
.popover .nf-select .select { min-width: 0; }
.popover .nf-select select { width: 100%; }
.popover .nf-error { grid-column: 2; color: var(--danger); font-size: 11.5px; }
.popover .nf-check { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--fg); cursor: pointer; }
.popover .nf-check input { accent-color: var(--accent); width: 15px; height: 15px; margin: 0; }
.popover .confirm-box {
  margin: 10px 0 0; padding: 10px 12px; border-radius: 11px; display: grid; gap: 10px;
  background: color-mix(in srgb, var(--danger) 10%, transparent); border: 1px solid color-mix(in srgb, var(--danger) 40%, transparent);
}
.popover .confirm-box .actions { margin: 0; }
.popover .confirm-text { font-size: 13px; line-height: 1.5; }
.btn.danger-solid { color: #fff; background: var(--danger); }
.btn.danger-solid:hover:not(:disabled) { background: color-mix(in srgb, var(--danger), #000 12%); }
.popover .filed { margin: 8px 0 0; color: var(--muted); font-size: 12px; }
.popover .filed a { color: var(--accent-hi); font-family: var(--mono); margin-right: 6px; }
.popover .elsewhere { margin: 0 0 8px; color: var(--muted); font-size: 12px; }
.popover .elsewhere a { color: var(--accent-hi); font-family: var(--mono); overflow-wrap: anywhere; }
.bar .badge {
  align-self: center; margin: 0 4px 0 2px; padding: 1px 7px; border-radius: 999px; font-size: 10.5px; font-weight: 600;
  text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); border: 1px solid var(--line-strong);
}
.bar .badge.env-prod { color: #fff; background: var(--danger); border-color: transparent; }
.bar .badge.env-staging { color: #1a1206; background: var(--pending); border-color: transparent; }
.btn.wide { width: 100%; justify-content: flex-start; }
.popover .reply-box { margin: 6px 0 0; padding: 10px 12px; border-radius: 11px; background: var(--accent-soft); }
.popover .status.asking { color: #1a1206; background: var(--pending); }
.popover .status.asking i { background: #1a1206; }
.popover .ask-box {
  margin: 6px 0 0; padding: 10px 12px; border-radius: 11px; display: grid; gap: 8px;
  background: color-mix(in srgb, var(--pending) 14%, transparent); border: 1px solid color-mix(in srgb, var(--pending) 45%, transparent);
}
.popover .ask-box .reply-head { margin: 0; color: color-mix(in srgb, var(--pending), var(--fg) 35%); }
/* A long question scrolls inside the card, which stays within the window. */
.popover .ask-text { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13px; line-height: 1.5; max-height: min(240px, 32vh); overflow-y: auto; overscroll-behavior: contain; padding-right: 2px; }
.popover .ask-detail {
  margin: 0; max-height: 120px; overflow: auto; padding: 7px 9px; border-radius: 8px; background: var(--hover);
  font: 11.5px/1.5 var(--mono); white-space: pre-wrap; overflow-wrap: anywhere;
}
.popover .ask-options { display: flex; flex-wrap: wrap; gap: 6px; }
.popover .ask-input { display: flex; gap: 6px; }
.popover .ask-input input {
  flex: 1; min-width: 0; height: 30px; padding: 0 10px; font: inherit; font-size: 13px; color: inherit;
  background: var(--solid); border: 1px solid var(--line); border-radius: 8px;
}
.popover .ask-input input:focus { outline: none; border-color: var(--mark); box-shadow: 0 0 0 3px color-mix(in srgb, var(--mark) 18%, transparent); }
.popover .ask-actions { display: flex; align-items: center; gap: 6px; }
.popover .ask-hint { flex: 1; color: var(--muted); font-size: 11.5px; }
.popover .reply { white-space: pre-wrap; max-height: min(200px, 28vh); overflow-y: auto; overscroll-behavior: contain; }
.popover .thread { margin: 6px 0 0; display: grid; gap: 6px; max-height: 220px; overflow-y: auto; overscroll-behavior: contain; padding: 2px; }
.popover .msg { display: grid; gap: 2px; padding: 7px 10px; border-radius: 10px; max-width: 88%; font-size: 13px; line-height: 1.45; }
.popover .msg.agent { justify-self: start; background: var(--accent-soft); border-top-left-radius: 3px; }
.popover .msg.developer { justify-self: end; background: var(--hover); border-top-right-radius: 3px; }
.popover .msg-who { display: flex; align-items: center; gap: 4px; font-size: 10.5px; font-weight: 600; color: var(--muted); text-transform: uppercase; letter-spacing: 0.05em; }
.popover .msg.agent .msg-who { color: var(--accent); }
.popover .msg-text { white-space: pre-wrap; overflow-wrap: anywhere; }
.popover .followup { margin: 8px 0 0; }
/* Improve: the model's draft, confirmed by the tester; and the ticket fields form. */
.popover .imp-row { display: flex; align-items: center; gap: 4px; margin: 6px 0 0; }
.popover .imp-row .imp-btn svg { color: var(--accent); }
.popover .imp-note { color: var(--faint); font-size: 11px; }
.popover .imp-card { display: grid; gap: 8px; padding: 10px 12px; border-radius: 12px; background: var(--accent-soft); border: 1px solid color-mix(in srgb, var(--accent) 30%, transparent); }
.popover .imp-card .reply-head { margin: 0; }
.popover .imp-card .actions { padding: 2px 0 0; }
.popover .imp-card.error { background: color-mix(in srgb, var(--danger) 10%, transparent); border-color: color-mix(in srgb, var(--danger) 40%, transparent); }
.popover .imp-card.error .reply-head { color: var(--danger); }
.popover .imp-card.view { margin: 6px 0 0; background: var(--hover); border-color: var(--line); }
.popover .imp-skel { display: grid; gap: 6px; }
.popover .imp-skel i { display: block; height: 10px; border-radius: 5px; background: color-mix(in srgb, var(--accent) 22%, transparent); animation: imp-pulse 1.2s ease-in-out infinite; }
.popover .imp-skel i:nth-child(2) { width: 80%; animation-delay: 0.15s; }
.popover .imp-skel i:nth-child(3) { width: 55%; animation-delay: 0.3s; }
@keyframes imp-pulse { 50% { opacity: 0.45; } }
@media (prefers-reduced-motion: reduce) { .popover .imp-skel i { animation: none; } }
.popover .imp-title { font-weight: 600; font-size: 13.5px; line-height: 1.4; overflow-wrap: anywhere; }
.popover .imp-text { font-size: 13px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
.popover .imp-ea { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 3px 10px; margin: 0; font-size: 12.5px; line-height: 1.45; }
.popover .imp-ea dt { color: var(--muted); font-weight: 600; }
.popover .imp-ea dd { margin: 0; overflow-wrap: anywhere; }
.popover .imp-steps { margin: 0; padding-left: 20px; font-size: 12.5px; line-height: 1.45; max-height: 120px; overflow-y: auto; }
.popover .imp-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.popover .imp-chip { position: relative; display: inline-flex; align-items: center; }
.popover .imp-chip select.imp-sev {
  appearance: none; height: 24px; padding: 0 24px 0 10px; border-radius: 999px; font: 600 11.5px/1 inherit; color: var(--fg);
  background: var(--solid); border: 1px solid var(--line-strong); cursor: pointer;
}
.popover .imp-chip select.imp-sev:focus-visible { outline: 2px solid var(--accent-ring); outline-offset: 1px; }
.popover .imp-chip svg { position: absolute; right: 8px; pointer-events: none; color: var(--muted); rotate: 90deg; }
.popover .imp-type { display: inline-flex; align-items: center; height: 24px; padding: 0 10px; border-radius: 999px; font-size: 11.5px; color: var(--muted); background: var(--hover); }
.popover .imp-orig { color: var(--muted); font-size: 12px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 72px; overflow-y: auto; }
.popover .imp-orig b { font-weight: 600; }
.popover .imp-privacy { color: var(--faint); font-size: 11px; }
.popover .imp-missing, .popover .rf-missing { color: var(--danger); font-size: 11.5px; }
.popover .rf-missing { margin: 6px 2px 0; }
.popover .imp-question { display: grid; gap: 6px; padding: 8px 10px; border-radius: 9px; background: var(--solid); border: 1px solid var(--line); }
.popover .imp-q { font-size: 13px; font-weight: 500; line-height: 1.45; }
.popover .imp-opts { display: flex; flex-wrap: wrap; gap: 6px; }
.popover .report-form { display: grid; gap: 8px; margin: 8px 0 0; padding: 10px 12px; border-radius: 11px; background: var(--hover); }
.popover .rf-row { display: grid; gap: 4px; font-size: 12px; color: var(--muted); }
.popover .rf-row .req, .popover .nf-select .req { color: var(--danger); font-style: normal; }
.popover .report-form textarea, .popover .report-form input[type="text"] {
  min-height: 0; padding: 6px 9px; font: inherit; font-size: 13px; line-height: 1.45; color: var(--fg);
  background: var(--solid); border: 1px solid var(--line); border-radius: 8px; resize: vertical;
}
.popover .report-form input[type="text"] { height: 30px; }
.popover .report-form textarea:focus, .popover .report-form input[type="text"]:focus { outline: none; border-color: var(--mark); box-shadow: 0 0 0 3px color-mix(in srgb, var(--mark) 18%, transparent); }
.popover .rf-pair { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.popover .rf-help { color: var(--muted); font-size: 11.5px; line-height: 1.4; }
.popover .reply-head { display: flex; align-items: center; gap: 6px; margin-bottom: 4px; font-size: 11px; font-weight: 600; color: var(--accent); text-transform: uppercase; letter-spacing: 0.05em; }
.actions { display: flex; justify-content: flex-end; align-items: center; gap: 6px; padding: 8px 2px 2px; }
.actions .spacer { flex: 1; }
.actions.two-rows { flex-direction: column; align-items: stretch; gap: 6px; }
.actions-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.actions-row.main > .btn { flex: 1 1 0; min-width: 0; justify-content: center; }
.actions-row.main > .btn > span:last-child, .actions-row.main > .btn { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* ---------- Agent question alert, at the right side: top, or bottom when the pin is below ---------- */
@keyframes slide-in { from { opacity: 0; translate: 16px 0; } }
.edge-alert {
  position: absolute; right: 16px; width: min(360px, calc(100vw - 32px)); display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px 10px;
  padding: 11px 11px 10px 12px; border-radius: 14px; pointer-events: auto; animation: slide-in 0.25s var(--ease-out);
  border-color: color-mix(in srgb, var(--pending) 55%, transparent);
  box-shadow: inset 3px 0 0 var(--pending), var(--shadow);
}
.edge-alert.top { top: 16px; }
.edge-alert.bottom { bottom: 16px; }
.edge-alert.top.near-dock { top: 72px; }
.edge-alert.bottom.near-dock { bottom: 72px; }
.edge-alert .ea-icon { flex: none; display: grid; place-items: center; width: 26px; height: 26px; border-radius: 8px; background: var(--pending); color: #1a1206; }
.edge-alert .ea-body { flex: 1; min-width: 0; }
.edge-alert .ea-title { font-weight: 600; font-size: 13px; line-height: 1.35; }
.edge-alert .ea-where { color: var(--muted); font-weight: 400; }
.edge-alert .ea-more { margin-left: 6px; padding: 0 6px; border-radius: 999px; background: var(--hover); color: var(--muted); font-size: 11px; font-weight: 500; white-space: nowrap; }
.edge-alert .ea-text {
  margin-top: 3px; color: var(--muted); font-size: 12.5px; line-height: 1.45; overflow-wrap: anywhere;
  display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;
}
.edge-alert .ea-actions { width: 100%; display: flex; justify-content: flex-end; align-items: center; gap: 6px; }
.edge-alert [data-action="dismiss-ask"] { position: absolute; top: 7px; right: 7px; }
.edge-alert .ea-body { padding-right: 26px; }
.edge-alert .ea-arrow { display: inline-grid; }
.edge-alert .ea-arrow.top { rotate: 180deg; }

/* ---------- Toast ---------- */
.toast {
  position: absolute; left: 50%; bottom: 84px; translate: -50% 0; display: flex; align-items: center; gap: 8px;
  max-width: min(480px, calc(100vw - 32px)); padding: 9px 14px 9px 10px; border-radius: 999px;
  background: var(--fg); color: var(--solid); font-weight: 500; box-shadow: var(--shadow); pointer-events: auto;
  animation: rise 0.25s var(--ease);
}
.toast svg { padding: 3px; width: 20px; height: 20px; border-radius: 50%; background: var(--resolved); color: #fff; }
.toast.error svg { background: var(--danger); }

@media (prefers-reduced-motion: reduce) {
  .root *, .root *::before, .root *::after { animation: none !important; transition: none !important; }
}
/* ---------- Note menu (⋯ in a card's header) ---------- */
.popover .menu-wrap { position: relative; flex: none; margin: -2px -2px 0 -4px; }
.popover .btn.more { color: var(--muted); }
/* The quick check: empty while being fixed, half filled once deployed (in review), filled when done. */
.popover .btn.quick-check { flex: none; width: 26px; min-width: 26px; padding: 0; margin-top: -2px; }
.popover .btn.quick-check:disabled { opacity: 1; cursor: default; }
.quick-check .qc {
  flex: none; box-sizing: border-box; display: grid; place-items: center; width: 18px; height: 18px; aspect-ratio: 1; border-radius: 50%;
  border: 1.5px solid var(--line-strong); color: var(--muted); transition: background 0.2s, border-color 0.2s, color 0.2s;
}
.quick-check:hover:not(:disabled) .qc { border-color: var(--resolved); color: var(--resolved); }
.quick-check.half .qc { border-color: var(--pending); color: var(--fg); background: linear-gradient(90deg, color-mix(in srgb, var(--pending) 70%, transparent) 50%, transparent 50%); }
.quick-check.half:hover:not(:disabled) .qc { border-color: var(--resolved); background: linear-gradient(90deg, color-mix(in srgb, var(--resolved) 70%, transparent) 50%, transparent 50%); color: var(--fg); }
.quick-check.full .qc { border-color: var(--resolved); background: var(--resolved); color: #fff; }
.popover .btn.more:hover:not(:disabled), .popover .btn.more.on { color: var(--fg); }
.note-menu {
  position: absolute; right: 0; top: calc(100% + 4px); z-index: 5; width: 248px; padding: 4px; border-radius: 12px;
  background: var(--solid); border: 1px solid var(--line-strong); box-shadow: var(--shadow);
  transform-origin: top right; animation: grow 0.14s var(--ease-out);
}
@media (prefers-reduced-motion: reduce) { .note-menu { animation: none; } }
.note-menu .mi {
  display: flex; align-items: center; gap: 9px; width: 100%; min-height: 32px; padding: 6px 9px; border: 0; border-radius: 8px;
  background: transparent; color: var(--fg); font-family: inherit; font-size: 12.5px; font-weight: 500; line-height: 1.3; text-align: left; cursor: pointer;
}
.note-menu .mi svg { flex: none; opacity: 0.8; }
.note-menu .mi .mi-label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.note-menu .mi:hover:not(:disabled), .note-menu .mi:focus-visible, .note-menu .mi.on { background: var(--hover); outline: none; }
.note-menu .mi:disabled { opacity: 0.45; cursor: default; }
.note-menu .mi.on:disabled { opacity: 1; }
.note-menu .mi.danger { color: var(--danger); }
.note-menu .mi-sep { height: 1px; margin: 4px 6px; background: var(--line); }
.note-menu .mi.back { color: var(--muted); font-weight: 600; }
.note-menu .mi.back + * { border-top: 1px solid var(--line); margin-top: 4px; padding-top: 4px; }
.note-menu .mi-note { display: flex; align-items: center; gap: 8px; padding: 6px 9px; color: var(--muted); font-size: 12px; line-height: 1.45; }
.note-menu .mi-note b { color: var(--fg); font-weight: 600; margin-left: -4px; }
.note-menu .mi-note.small { font-size: 11.5px; border-top: 1px solid var(--line); margin-top: 4px; padding-top: 8px; }
.note-menu .mi-note.err { color: var(--danger); }
.note-menu .dot { flex: none; width: 8px; height: 8px; margin: 0 3px; border-radius: 50%; background: var(--dismissed); }
.note-menu .dot.st-todo { background: var(--dismissed); }
.note-menu .dot.st-progress { background: var(--ack); }
.note-menu .dot.st-review { background: var(--pending); }
.note-menu .dot.st-done { background: var(--resolved); }

.popover .team-shot { display: flex; align-items: center; gap: 7px; margin: 6px 2px 0; color: var(--muted); font-size: 12px; cursor: pointer; }
.popover .team-shot input { margin: 0; accent-color: var(--accent); }

`;

/** Injected into the page (not the shadow root) while annotate mode is on. */
export const PAGE_CURSOR_CSS = '*, *::before, *::after { cursor: crosshair !important; }';

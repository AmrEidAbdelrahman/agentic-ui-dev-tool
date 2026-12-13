import type { CaptureRequest } from './shared.js';

export const MAX_WIDTH = 1600;
export const QUALITY = 0.8;
/** Chrome allows about two captureVisibleTab calls per second per extension. */
export const CAPTURE_GAP_MS = 550;

type Rect = { x: number; y: number; width: number; height: number };

/** Runs captures one at a time with a gap, so Chrome's rate limit never rejects one. */
export class CaptureQueue {
  private last = 0;
  private chain: Promise<unknown> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(async () => {
      const wait = this.last + CAPTURE_GAP_MS - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      try {
        return await fn();
      } finally {
        this.last = Date.now();
      }
    });
    this.chain = next.catch(() => {});
    return next;
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** The outline colour when none is chosen: the toolbar's default purple. */
const ACCENT = '#6457f9';

function roundRect(ctx: OffscreenCanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

/** Splits text into at most `maxLines` lines that fit `maxWidth`, ending with … when cut. */
function wrap(ctx: OffscreenCanvasRenderingContext2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width <= maxWidth || !line) { line = next; continue; }
    lines.push(line);
    line = word;
    if (lines.length === maxLines) break;
  }
  if (lines.length < maxLines && line) lines.push(line);
  const cut = lines.join(' ').length < text.replace(/\s+/g, ' ').trim().length;
  if (cut) {
    let last = lines[lines.length - 1] ?? '';
    while (last && ctx.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1);
    lines[lines.length - 1] = `${last.trimEnd()}…`;
  }
  return lines;
}

/**
 * Makes the selection impossible to miss: dims the rest of the page, draws a
 * thick outline with a white halo (visible on dark and light pages), and puts
 * the comment in a callout next to it.
 */
function highlight(
  ctx: OffscreenCanvasRenderingContext2D, r: Rect, img: { w: number; h: number }, k: number, label?: string, color = ACCENT,
  parts?: Array<Rect & { n: number }>,
): void {
  const tint = /^#[0-9a-f]{6}$/i.test(color) ? color : ACCENT;
  const u = Math.max(1, k); // one CSS pixel in image pixels
  const pad = 4 * u;
  const grow = (b: Rect): Rect => ({ x: b.x - pad, y: b.y - pad, width: b.width + pad * 2, height: b.height + pad * 2 });
  // The callout keeps clear of the whole selection; the outlines go round each element.
  const box = grow(r);
  const holes = parts?.length ? parts.map((p) => ({ ...grow(p), n: p.n })) : [{ ...box, n: 0 }];
  const radius = 6 * u;

  // Spotlight: dim everything outside the selection. Holes are cut on a layer of their own, so
  // overlapping elements (a parent and its child, neighbours) stay clear.
  const dim = new OffscreenCanvas(img.w, img.h);
  const dctx = dim.getContext('2d')!;
  dctx.fillStyle = 'rgba(10, 10, 20, 0.45)';
  dctx.fillRect(0, 0, img.w, img.h);
  dctx.globalCompositeOperation = 'destination-out';
  dctx.fillStyle = '#000';
  for (const b of holes) { dctx.beginPath(); dctx.roundRect(b.x, b.y, b.width, b.height, radius); dctx.fill(); }
  ctx.drawImage(dim, 0, 0);

  // Outlines: white halos first, then thick accent lines, so one never hides another's line.
  for (const b of holes) {
    roundRect(ctx, b.x, b.y, b.width, b.height, radius);
    ctx.lineWidth = 7 * u;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }
  for (const b of holes) {
    roundRect(ctx, b.x, b.y, b.width, b.height, radius);
    ctx.lineWidth = 3.5 * u;
    ctx.strokeStyle = tint;
    ctx.stroke();
  }

  // Several elements: each one's number, as listed in the ticket, on its top-left corner.
  if (parts?.length) {
    const d = 18 * u;
    ctx.font = `700 ${11 * u}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const b of holes) {
      const cx = Math.min(Math.max(d / 2 + 2 * u, b.x), img.w - d / 2 - 2 * u);
      const cy = Math.min(Math.max(d / 2 + 2 * u, b.y), img.h - d / 2 - 2 * u);
      ctx.beginPath();
      ctx.arc(cx, cy, d / 2, 0, Math.PI * 2);
      ctx.fillStyle = tint;
      ctx.fill();
      ctx.lineWidth = 2 * u;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.fillText(String(b.n), cx, cy + 0.5 * u);
    }
    ctx.textAlign = 'start';
  }

  if (!label?.trim()) return;

  // Callout with the comment: below the selection, or above when there's no room.
  const font = 14 * u;
  ctx.font = `600 ${font}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  const maxText = Math.min(360 * u, img.w - 24 * u);
  const lines = wrap(ctx, label, maxText, 3);
  const lineH = font * 1.35;
  const padX = 10 * u, padY = 8 * u;
  const bw = Math.max(...lines.map((l) => ctx.measureText(l).width)) + padX * 2;
  const bh = lines.length * lineH + padY * 2;
  const gap = 10 * u;
  const clampX = (x: number) => Math.min(Math.max(4 * u, x), img.w - bw - 4 * u);
  const fits = (y: number) => y >= 4 * u && y + bh <= img.h - 4 * u;
  const clear = (x: number, y: number) => holes.every((b) => x + bw < b.x - 2 * u || x > b.x + b.width + 2 * u || y + bh < b.y - 2 * u || y > b.y + b.height + 2 * u);
  // Below the selection, else above it; for several elements, else next to one of them, where
  // it covers none. Failing all that, below (or at the top), as for one element.
  const spots: Array<{ x: number; y: number; below: boolean; at: Rect }> = [];
  for (const at of [box, ...(parts?.length ? holes : [])]) {
    spots.push({ x: clampX(at.x), y: at.y + at.height + gap, below: true, at }, { x: clampX(at.x), y: at.y - gap - bh, below: false, at });
  }
  const best = spots.find((s) => fits(s.y) && clear(s.x, s.y));
  const fallbackBelow = box.y + box.height + gap + bh <= img.h;
  const { x: bx, y: by, below, at } = best ?? {
    x: clampX(box.x), y: fallbackBelow ? box.y + box.height + gap : Math.max(4 * u, box.y - gap - bh), below: fallbackBelow, at: box,
  };

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
  ctx.shadowBlur = 12 * u;
  ctx.shadowOffsetY = 3 * u;
  roundRect(ctx, bx, by, bw, bh, 8 * u);
  ctx.fillStyle = tint;
  ctx.fill();
  ctx.restore();
  roundRect(ctx, bx, by, bw, bh, 8 * u);
  ctx.lineWidth = 2 * u;
  ctx.strokeStyle = '#ffffff';
  ctx.stroke();

  // A small pointer from the callout to the selection.
  const px = Math.min(Math.max(bx + 14 * u, at.x + 14 * u), bx + bw - 14 * u);
  ctx.beginPath();
  if (below) { ctx.moveTo(px - 7 * u, by + 1); ctx.lineTo(px, by - 7 * u); ctx.lineTo(px + 7 * u, by + 1); }
  else { ctx.moveTo(px - 7 * u, by + bh - 1); ctx.lineTo(px, by + bh + 7 * u); ctx.lineTo(px + 7 * u, by + bh - 1); }
  ctx.closePath();
  ctx.fillStyle = tint;
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'top';
  lines.forEach((l, i) => ctx.fillText(l, bx + padX, by + padY + i * lineH + (lineH - font) / 2));
}

/**
 * Masks form fields, highlights the selection with the comment, scales to at most 1600 px wide and
 * encodes as WebP. Returns the outline rect in image pixels, for cropping.
 */
export async function processCapture(pngDataUrl: string, req: CaptureRequest): Promise<{ dataUrl: string; rect: Rect }> {
  const blob = await (await fetch(pngDataUrl)).blob();
  const bitmap = await createImageBitmap(blob);
  // Captured pixels per CSS pixel (devicePixelRatio and zoom).
  const ratio = bitmap.width / Math.max(1, req.viewport.width);
  const scale = Math.min(1, MAX_WIDTH / bitmap.width);
  const w = Math.round(bitmap.width * scale), hgt = Math.round(bitmap.height * scale);
  const canvas = new OffscreenCanvas(w, hgt);
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0, w, hgt);
  bitmap.close();
  const k = ratio * scale;
  const toImage = (r: Rect): Rect => ({ x: Math.round(r.x * k), y: Math.round(r.y * k), width: Math.round(r.width * k), height: Math.round(r.height * k) });

  // Form values never leave the browser: paint over every field.
  ctx.fillStyle = '#9ca3af';
  for (const m of req.masks) {
    const r = toImage(m);
    ctx.fillRect(r.x, r.y, r.width, r.height);
  }
  let rect: Rect = { x: 0, y: 0, width: w, height: hgt };
  if (req.outline) {
    rect = toImage(req.outline);
    highlight(ctx, rect, { w, h: hgt }, k, req.label, req.color, req.outlines?.map((o) => ({ ...toImage(o), n: o.n })));
  }
  const out = await canvas.convertToBlob({ type: 'image/webp', quality: QUALITY });
  const type = out.type || 'image/webp'; // falls back to PNG where WebP encoding is missing
  return { dataUrl: `data:${type};base64,${bytesToBase64(new Uint8Array(await out.arrayBuffer()))}`, rect };
}

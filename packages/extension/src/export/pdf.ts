// The PDF report. Pages are drawn on a canvas with the browser's own fonts, then stored
// as JPEG images in a minimal PDF. PDF's built-in fonts only cover Western European
// letters; drawing the pages lets any language (Arabic, Hebrew, Chinese, emoji) show
// correctly, right-to-left included. The cost: the PDF's text isn't selectable (the
// web page export is).

import type { Row } from './formats.js';
import { concat } from './zip.js';

/** A4 in PDF points (1/72 inch). */
export const PAGE = { width: 595.28, height: 841.89 };

export interface PdfPage { jpeg: Uint8Array; width: number; height: number }

/** A PDF with one full-page JPEG image per page. */
export function buildPdf(pages: PdfPage[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let size = 0;
  const push = (p: Uint8Array | string) => { const b = typeof p === 'string' ? enc.encode(p) : p; parts.push(b); size += b.length; };
  const obj = (id: number, ...body: Array<Uint8Array | string>) => { offsets[id] = size; push(`${id} 0 obj\n`); body.forEach(push); push('\nendobj\n'); };

  // Objects: 1 catalog, 2 page tree, then per page: page, contents, image.
  const pageId = (i: number) => 3 + i * 3;
  push('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n'); // the comment's high bytes mark the file as binary
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${pageId(i)} 0 R`).join(' ')}] >>`);
  const w = PAGE.width.toFixed(2), hgt = PAGE.height.toFixed(2);
  pages.forEach((p, i) => {
    const id = pageId(i);
    obj(id, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${hgt}] /Resources << /XObject << /Im0 ${id + 2} 0 R >> >> /Contents ${id + 1} 0 R >>`);
    const content = `q ${w} 0 0 ${hgt} 0 0 cm /Im0 Do Q`;
    obj(id + 1, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
    obj(id + 2,
      `<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`,
      p.jpeg, '\nendstream');
  });
  const count = 3 + pages.length * 3;
  const xref = size;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id++) push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return concat(parts);
}

// ---- Drawing the pages ----

const SCALE = 2;                 // canvas pixels per point: sharp enough to print
const MARGIN = 40;
const FONT = 'system-ui, -apple-system, "Segoe UI", "Noto Sans", "Noto Sans Arabic", sans-serif';
const RTL = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const COLORS = { text: '#111114', muted: '#6e6e7a', line: '#e4e4ea', accent: '#6457f9' };

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

/** Lines that fit `width`, breaking at spaces, or anywhere for long words and scripts without spaces. */
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/(\s+)/)) {
      const next = line + word;
      if (ctx.measureText(next).width <= width) { line = next; continue; }
      if (line.trim()) out.push(line.trimEnd());
      line = word.trimStart();
      // A single word wider than the line: break it by characters.
      while (ctx.measureText(line).width > width) {
        let cut = line.length - 1;
        while (cut > 1 && ctx.measureText(line.slice(0, cut)).width > width) cut--;
        out.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}

export interface PdfProgress { (page: number): void }

/** Draws the report and returns the PDF bytes. Needs a DOM (canvas): the export page. */
export async function renderPdf(list: Row[], when: Date, onPage?: PdfProgress): Promise<Uint8Array> {
  const pages: PdfPage[] = [];
  const W = PAGE.width, H = PAGE.height, contentW = W - MARGIN * 2;
  let canvas!: HTMLCanvasElement, ctx!: CanvasRenderingContext2D;
  let y = 0;

  const finish = async () => {
    // Page number.
    ctx.font = `9px ${FONT}`; ctx.fillStyle = COLORS.muted; ctx.textAlign = 'center'; ctx.direction = 'ltr';
    ctx.fillText(String(pages.length + 1), W / 2, H - 20);
    const blob = await new Promise<Blob>((r, j) => canvas.toBlob((b) => (b ? r(b) : j(new Error('Couldn\'t draw the PDF page.'))), 'image/jpeg', 0.88));
    pages.push({ jpeg: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height });
    onPage?.(pages.length);
  };
  const newPage = async () => {
    if (canvas) await finish();
    canvas = document.createElement('canvas');
    canvas.width = Math.round(W * SCALE);
    canvas.height = Math.round(H * SCALE);
    ctx = canvas.getContext('2d')!;
    ctx.scale(SCALE, SCALE);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    ctx.textBaseline = 'top';
    y = MARGIN;
  };
  const ensure = async (h: number) => { if (y + h > H - MARGIN) await newPage(); };
  /** Text in lines, right-aligned for right-to-left scripts, breaking pages as needed. */
  const text = async (s: string, size: number, color: string, opts: { weight?: number; x?: number; width?: number; gap?: number } = {}) => {
    const x = opts.x ?? MARGIN, width = opts.width ?? contentW, lh = size * 1.4;
    ctx.font = `${opts.weight ?? 400} ${size}px ${FONT}`;
    for (const line of wrap(ctx, s, width)) {
      await ensure(lh);
      ctx.font = `${opts.weight ?? 400} ${size}px ${FONT}`;
      ctx.fillStyle = color;
      const rtl = RTL.test(line);
      ctx.direction = rtl ? 'rtl' : 'ltr';
      ctx.textAlign = rtl ? 'right' : 'left';
      ctx.fillText(line, rtl ? x + width : x, y);
      y += lh;
    }
    y += opts.gap ?? 0;
  };

  await newPage();
  await text('Comments', 22, COLORS.text, { weight: 700, gap: 2 });
  await text(`Exported ${when.toLocaleString()} · ${list.length} comment${list.length === 1 ? '' : 's'}`, 10, COLORS.muted, { gap: 10 });

  let site = '';
  for (const r of list) {
    if (r.site !== site) {
      site = r.site;
      await ensure(40);
      y += 8;
      await text(`${r.site}${r.env ? ` · ${r.env}` : ''}`, 14, COLORS.text, { weight: 600, gap: 4 });
    }
    // Keep a comment's start with its number: at least the badge and two lines.
    await ensure(60);
    ctx.strokeStyle = COLORS.line; ctx.lineWidth = 0.75;
    ctx.beginPath(); ctx.moveTo(MARGIN, y); ctx.lineTo(W - MARGIN, y); ctx.stroke();
    y += 10;
    const top = y;
    ctx.fillStyle = COLORS.accent;
    ctx.beginPath(); ctx.roundRect(MARGIN, top, 20, 20, [10, 10, 10, 3]); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = `700 9px ${FONT}`; ctx.textAlign = 'center'; ctx.direction = 'ltr';
    ctx.fillText(String(r.n), MARGIN + 10, top + 6);
    const x = MARGIN + 30, width = contentW - 30;
    await text(r.comment, 12, COLORS.text, { x, width, weight: 500, gap: 4 });
    const meta = [
      `Page: ${r.pageTitle ? `${r.pageTitle} — ` : ''}${r.url}`,
      `On: ${r.element}`,
      ...(r.component ? [`Component: ${r.component}${r.source ? ` (${r.source})` : ''}`] : []),
      `Status: ${r.status}${r.links.length ? ` · ${r.links.join(' ')}` : ''}`,
      ...r.details,
      `Created: ${new Date(r.created).toLocaleString()}`,
    ];
    for (const m of meta) await text(m, 9, COLORS.muted, { x, width });
    if (r.shot) {
      const img = await loadImage(r.shot.dataUrl);
      if (img) {
        const scale = Math.min(width / img.width, 300 / img.height, 1);
        const iw = img.width * scale, ih = img.height * scale;
        y += 6;
        await ensure(ih);
        ctx.drawImage(img, x, y, iw, ih);
        ctx.strokeStyle = COLORS.line; ctx.strokeRect(x, y, iw, ih);
        y += ih;
      }
    }
    y += 12;
  }
  await finish();
  return buildPdf(pages);
}

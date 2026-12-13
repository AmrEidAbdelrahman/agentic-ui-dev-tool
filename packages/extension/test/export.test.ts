import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Annotation } from '@agentic-ui/core';
import { buildTextExport, csvCell, rows, toHtml, type ExportSite } from '../src/export/formats.js';
import { buildPdf } from '../src/export/pdf.js';
import { crc32, zip } from '../src/export/zip.js';

// A 1x1 PNG.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function note(id: string, comment: string, extra: Partial<Annotation> = {}): Annotation {
  return {
    schemaVersion: 1, id, createdAt: '2026-11-13T10:00:00.000Z', comment, status: 'draft',
    page: { url: 'https://shop.example.com/cart', title: 'Cart', viewport: { width: 1280, height: 800, dpr: 1 } },
    target: { kind: 'text', text: 'Pay', element: { selector: 'button', tag: 'button', rect: { x: 0, y: 0, width: 1, height: 1 }, anchors: { text: 'Pay now' }, component: { name: 'PayButton', hierarchy: ['Cart', 'PayButton'], source: { file: 'src/Pay.tsx', line: 12 } } } },
    ...extra,
  };
}

const SITES: ExportSite[] = [{
  origin: 'https://shop.example.com', env: 'staging',
  notes: [
    note('a', 'Make it "bigger", please\nand green', { screenshot: { dataUrl: PNG, rect: { x: 0, y: 0, width: 1, height: 1 } } }),
    note('b', '=HYPERLINK("http://evil")', { status: 'pending', sentTo: ['jira'], extensions: { links: { jira: 'https://acme.atlassian.net/browse/SHOP-1' }, jiraAssignee: { accountId: 'x', displayName: 'Ada' } } }),
    note('c', 'زر الدفع غير واضح'),
  ],
}];

const unzipList = (bytes: Uint8Array): { names: string[]; ok: boolean } => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'aui-zip-')), 'x.zip');
  writeFileSync(file, bytes);
  const out = execFileSync('python3', ['-I', '-c', 'import zipfile,sys,json; z=zipfile.ZipFile(sys.argv[1]); print(json.dumps({"bad": z.testzip(), "names": z.namelist()}))', file]).toString();
  const r = JSON.parse(out) as { bad: string | null; names: string[] };
  return { names: r.names, ok: r.bad === null };
};

describe('export rows', () => {
  it('flattens each comment with what it is on, its links and connector details', () => {
    const [a, b] = rows(SITES);
    expect(a).toMatchObject({ n: 1, env: 'staging', element: 'PayButton "Pay now"', component: 'Cart > PayButton', source: 'src/Pay.tsx:12', shotFile: 'screenshots/001-shop.example.com.png' });
    expect(b).toMatchObject({ n: 2, status: 'pending', links: ['https://acme.atlassian.net/browse/SHOP-1'], details: ['Assignee: Ada'] });
    expect(b!.shot).toBeUndefined();
  });
});

describe('spreadsheet', () => {
  it('quotes cells and keeps formulas from running', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=1+1')).toBe("'=1+1");
    expect(csvCell('-5')).toBe("'-5");
  });

  it('comes as a zip with its screenshots, and opens in Excel as UTF-8', () => {
    const f = buildTextExport('csv', SITES, new Date('2026-11-13T12:00:00Z'));
    expect(f.name).toBe('comments-shop.example.com-2026-11-13.zip');
    const { names, ok } = unzipList(f.data as Uint8Array);
    expect(ok).toBe(true);
    expect(names).toEqual(['comments-shop.example.com-2026-11-13.csv', 'screenshots/001-shop.example.com.png']);
    const csv = buildTextExport('csv', [{ ...SITES[0]!, notes: SITES[0]!.notes.slice(1) }]).data as string;
    expect(csv.startsWith('﻿#,Site,')).toBe(true);
    expect(csv).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect(csv).toContain('زر الدفع غير واضح');
  });
});

describe('JSON and Markdown', () => {
  it('reference screenshot files instead of embedding them', () => {
    const f = buildTextExport('json', SITES);
    const { names } = unzipList(f.data as Uint8Array);
    const json = names[0]!;
    expect(json.endsWith('.json')).toBe(true);
    const md = buildTextExport('md', [{ ...SITES[0]!, notes: [SITES[0]!.notes[0]!] }]);
    expect(md.name.endsWith('.zip')).toBe(true);
    // Without screenshots, the plain file.
    const plain = buildTextExport('json', [{ ...SITES[0]!, notes: SITES[0]!.notes.slice(1) }]);
    expect(plain.name.endsWith('.json')).toBe(true);
    const data = JSON.parse(plain.data as string) as { format: string; sites: Array<{ notes: Annotation[] }> };
    expect(data.format).toBe('agentic-ui-export');
    expect(data.sites[0]!.notes).toHaveLength(2);
  });
});

describe('web page', () => {
  it('escapes comments, embeds screenshots, and links only to http(s)', () => {
    const html = toHtml(rows([{ origin: 'https://x.test', notes: [
      note('a', '<script>alert(1)</script>', { screenshot: { dataUrl: PNG, rect: { x: 0, y: 0, width: 1, height: 1 } } }),
      note('b', 'ok', { page: { url: 'javascript:alert(1)', title: 'x', viewport: { width: 1, height: 1, dpr: 1 } } }),
    ] }]), new Date());
    expect(html).not.toContain('<script>alert');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain(`src="${PNG}"`);
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain('dir="auto"');
  });
});

describe('zip and pdf writers', () => {
  it('computes the standard CRC-32', () => {
    expect(crc32(new TextEncoder().encode('123456789')).toString(16)).toBe('cbf43926');
  });

  it('writes UTF-8 names that other tools read', () => {
    const { names, ok } = unzipList(zip([{ name: 'تعليقات.txt', data: 'hi' }, { name: 'a/b.bin', data: new Uint8Array([0, 1, 2]) }]));
    expect(ok).toBe(true);
    expect(names).toEqual(['تعليقات.txt', 'a/b.bin']);
  });

  it('writes a PDF whose cross-reference table points at each object', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const pdf = buildPdf([{ jpeg, width: 2, height: 2 }, { jpeg, width: 2, height: 2 }]);
    const text = new TextDecoder('latin1').decode(pdf);
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    expect(text).toContain('/Count 2');
    const start = Number(/startxref\n(\d+)/.exec(text)![1]);
    expect(text.slice(start, start + 4)).toBe('xref');
    const entries = [...text.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    expect(entries).toHaveLength(8); // catalog, pages, and 3 objects per page
    entries.forEach((offset, i) => expect(text.slice(offset).startsWith(`${i + 1} 0 obj`)).toBe(true));
  });
});

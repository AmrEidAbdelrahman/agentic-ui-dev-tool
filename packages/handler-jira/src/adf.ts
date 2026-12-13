// Atlassian Document Format: REST API v3 takes rich text as this JSON tree, not
// as a string. This converts only what core's markdown formatter produces:
// headings, paragraphs of "Key: value" lines, "- " lists, fenced code, and URLs.

export interface AdfMark { type: 'link'; attrs: { href: string } }
export interface AdfText { type: 'text'; text: string; marks?: AdfMark[] }
export interface AdfHardBreak { type: 'hardBreak' }
export type AdfInline = AdfText | AdfHardBreak;
export type AdfNode =
  | { type: 'paragraph'; content: AdfInline[] }
  | { type: 'heading'; attrs: { level: number }; content: AdfInline[] }
  | { type: 'codeBlock'; attrs: { language?: string }; content: AdfText[] }
  | { type: 'bulletList'; content: Array<{ type: 'listItem'; content: AdfNode[] }> }
  | { type: 'orderedList'; attrs?: { order: number }; content: Array<{ type: 'listItem'; content: AdfNode[] }> }
  | { type: 'expand'; attrs: { title: string }; content: AdfNode[] }
  | { type: 'rule' };
export interface AdfDoc { type: 'doc'; version: 1; content: AdfNode[] }

const URL_RE = /https?:\/\/[^\s<>"')\]]+/g;

/** Text with bare http(s) URLs turned into links. Empty text nodes are not allowed in ADF. */
export function inline(text: string): AdfText[] {
  const out: AdfText[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    const i = m.index ?? 0;
    if (i > last) out.push({ type: 'text', text: text.slice(last, i) });
    out.push({ type: 'text', text: m[0], marks: [{ type: 'link', attrs: { href: m[0] } }] });
    last = i + m[0].length;
  }
  if (last < text.length) out.push({ type: 'text', text: text.slice(last) });
  return out;
}

function lines(ls: string[]): AdfInline[] {
  const out: AdfInline[] = [];
  ls.forEach((l, i) => {
    if (i > 0) out.push({ type: 'hardBreak' });
    out.push(...inline(l));
  });
  return out;
}

export function paragraph(text: string): AdfNode {
  return { type: 'paragraph', content: lines(text.split('\n')) };
}

export function codeBlock(code: string, language?: string): AdfNode {
  return { type: 'codeBlock', attrs: language ? { language } : {}, content: code ? [{ type: 'text', text: code }] : [] };
}

export function expand(title: string, content: AdfNode[]): AdfNode {
  return { type: 'expand', attrs: { title }, content };
}

/** Converts the markdown subset core produces. Consecutive plain lines form one paragraph. */
export function markdownToAdf(md: string): AdfNode[] {
  const out: AdfNode[] = [];
  const src = md.replace(/\r\n/g, '\n').split('\n');
  let para: string[] = [];
  let list: string[] = [];
  const flushPara = () => { if (para.length) out.push({ type: 'paragraph', content: lines(para) }); para = []; };
  const flushList = () => {
    if (list.length) out.push({ type: 'bulletList', content: list.map((t) => ({ type: 'listItem' as const, content: [paragraph(t)] })) });
    list = [];
  };
  for (let i = 0; i < src.length; i++) {
    const line = src[i]!;
    const fence = line.match(/^```(\w*)\s*$/);
    if (fence) {
      flushPara(); flushList();
      const code: string[] = [];
      for (i++; i < src.length && !/^```\s*$/.test(src[i]!); i++) code.push(src[i]!);
      out.push(codeBlock(code.join('\n'), fence[1] || undefined));
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushPara(); flushList();
      out.push({ type: 'heading', attrs: { level: heading[1]!.length }, content: inline(heading[2]!) });
      continue;
    }
    const item = line.match(/^\s*[-*]\s+(.*)$/);
    if (item) { flushPara(); list.push(item[1]!); continue; }
    if (line.trim() === '') { flushPara(); flushList(); continue; }
    flushList();
    para.push(line);
  }
  flushPara(); flushList();
  return out;
}

export function doc(content: AdfNode[]): AdfDoc {
  return { type: 'doc', version: 1, content };
}

/** Plain-text length of a document, which is what Jira's 32,767-character limit counts. */
export function textLength(node: unknown): number {
  if (!node || typeof node !== 'object') return 0;
  const n = node as { text?: string; content?: unknown[] };
  return (n.text?.length ?? 0) + (n.content ?? []).reduce<number>((sum, c) => sum + textLength(c), 0);
}

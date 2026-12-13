// Azure DevOps keeps rich text (Description, Repro Steps) as HTML. This converts only
// what core's markdown formatter produces: headings, paragraphs of "Key: value" lines,
// "- " lists, fenced code, and URLs. Everything is escaped: notes are user text.

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const URL_RE = /https?:\/\/[^\s<>"')\]]+/g;

/** Escaped text with bare http(s) URLs turned into links. */
export function inline(text: string): string {
  let out = '';
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    const i = m.index ?? 0;
    out += escapeHtml(text.slice(last, i));
    const url = escapeHtml(m[0]);
    out += `<a href="${url}">${url}</a>`;
    last = i + m[0].length;
  }
  return out + escapeHtml(text.slice(last));
}

/** A paragraph; its lines are kept as line breaks. */
export function paragraph(text: string): string {
  return `<p>${text.split('\n').map(inline).join('<br>')}</p>`;
}

export function heading(text: string, level = 3): string {
  return `<h${level}>${inline(text)}</h${level}>`;
}

export function list(items: string[], ordered = false): string {
  const tag = ordered ? 'ol' : 'ul';
  return `<${tag}>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</${tag}>`;
}

export function codeBlock(code: string): string {
  return `<pre><code>${escapeHtml(code)}</code></pre>`;
}

/** Converts the markdown subset core produces. Consecutive plain lines form one paragraph. */
export function markdownToHtml(md: string): string {
  const out: string[] = [];
  const src = md.replace(/\r\n/g, '\n').split('\n');
  let para: string[] = [];
  let items: string[] = [];
  const flushPara = () => { if (para.length) out.push(paragraph(para.join('\n'))); para = []; };
  const flushList = () => { if (items.length) out.push(list(items)); items = []; };
  for (let i = 0; i < src.length; i++) {
    const line = src[i]!;
    if (/^```\w*\s*$/.test(line)) {
      flushPara(); flushList();
      const code: string[] = [];
      for (i++; i < src.length && !/^```\s*$/.test(src[i]!); i++) code.push(src[i]!);
      out.push(codeBlock(code.join('\n')));
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) { flushPara(); flushList(); out.push(heading(h[2]!, h[1]!.length)); continue; }
    const item = /^\s*[-*]\s+(.*)$/.exec(line);
    if (item) { flushPara(); items.push(item[1]!); continue; }
    if (line.trim() === '') { flushPara(); flushList(); continue; }
    flushList();
    para.push(line);
  }
  flushPara(); flushList();
  return out.join('');
}

/** The text of the `<pre>` blocks in an HTML description, unescaped. */
export function preBlocks(html: string): string[] {
  const unescape = (s: string) => s.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
  return [...html.matchAll(/<pre[^>]*>([\s\S]*?)<\/pre>/gi)].map((m) => unescape(m[1]!));
}

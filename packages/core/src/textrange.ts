// Finds a quoted piece of text again inside its element, so a text comment can show
// exactly which words it is about after a reload. Whitespace is compared loosely: the
// quote was saved with runs of whitespace collapsed (see textTarget), and the page's
// line breaks and indentation don't matter to the reader.

const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);

/** The range of `text` inside `root`, or null when it isn't there (the page changed). */
export function findText(root: Element, text: string): Range | null {
  const needle = text.replace(/\s+/g, ' ').trim();
  if (!needle) return null;
  // The element's text with whitespace collapsed, and where each character came from.
  let hay = '';
  const from: Array<{ node: Text; offset: number }> = [];
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement && SKIP.has(n.parentElement.tagName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    const s = n.data;
    for (let i = 0; i < s.length; i++) {
      const space = /\s/.test(s[i]!);
      if (space && (hay.length === 0 || hay.endsWith(' '))) continue;
      hay += space ? ' ' : s[i];
      from.push({ node: n, offset: i });
    }
  }
  const at = hay.indexOf(needle);
  if (at < 0) return null;
  const start = from[at]!, end = from[at + needle.length - 1]!;
  const range = doc.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset + 1);
  return range;
}

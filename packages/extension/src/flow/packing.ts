// How the kept minutes are packed: small enough to keep a lot, cheap for the page.
//
//   CSS once  rrweb inlines every stylesheet into each snapshot (and into added <style>
//             elements). The page swaps each large one for a reference and sends its text
//             only the first time; the service worker stores it once per tab.
//   gzip      The service worker compresses each batch before storing it, off the page's
//             main thread. Readers (the Replay tab, making a replay) decompress and put the
//             CSS back.

/** A reference to a stylesheet stored on its own, in place of its text. */
export const CSS_REF = 'aui-css:';
/** Stylesheets shorter than this stay inline: a reference wouldn't save anything. */
export const CSS_REF_MIN = 1024;

/** A 64-bit hash of a string, as 16 hex digits (two 32-bit FNV-1a variants). */
export function hashText(s: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
    b ^= b >>> 15;
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

/**
 * Serializes events with large stylesheets replaced by references. `refs` collects the
 * hashes the JSON refers to; `fresh` gets the text of those not in `sent` (then added to it).
 */
export function packJson(events: unknown, sent: Set<string>, refs: Set<string>, fresh: Record<string, string>): string {
  return JSON.stringify(events, function replacer(this: Record<string, unknown>, key, value) {
    if (typeof value !== 'string' || value.length < CSS_REF_MIN) return value;
    // <link>/<style> elements' inlined sheets, and the text inside <style> elements.
    if (key !== '_cssText' && !(key === 'textContent' && this.isStyle === true)) return value;
    const hash = hashText(value);
    refs.add(hash);
    if (!sent.has(hash)) { sent.add(hash); fresh[hash] = value; }
    return CSS_REF + hash;
  });
}

/** Parses packed JSON, putting each stylesheet back (an unknown one becomes empty). */
export function unpackJson<T>(json: string, css: Map<string, string>): T {
  return JSON.parse(json, (_key, value) =>
    typeof value === 'string' && value.startsWith(CSS_REF) ? css.get(value.slice(CSS_REF.length)) ?? '' : value) as T;
}

/** gzip, in the service worker or an extension page. */
export async function gzip(text: string): Promise<Blob> {
  return new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
}

export async function gunzip(blob: Blob): Promise<string> {
  return new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).text();
}

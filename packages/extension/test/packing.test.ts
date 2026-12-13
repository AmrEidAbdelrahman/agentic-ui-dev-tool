import { describe, expect, it } from 'vitest';
import { CSS_REF, CSS_REF_MIN, gunzip, gzip, hashText, packJson, unpackJson } from '../src/flow/packing.js';

const css = `.btn { color: red; }\n${'.x { margin: 0; }\n'.repeat(200)}`;
const small = '.a { color: blue; }';
// A snapshot as rrweb writes it: a <link> with its sheet inlined, a <style> with its text, and a small inline style.
const snapshot = (n: number) => ({
  type: 2, timestamp: n, data: {
    node: {
      type: 0, id: 1, childNodes: [
        { type: 2, id: 2, tagName: 'link', attributes: { rel: 'stylesheet', _cssText: css }, childNodes: [] },
        { type: 2, id: 3, tagName: 'style', attributes: {}, childNodes: [{ type: 3, id: 4, textContent: css, isStyle: true }] },
        { type: 2, id: 5, tagName: 'style', attributes: { _cssText: small }, childNodes: [] },
        { type: 2, id: 6, tagName: 'p', attributes: {}, childNodes: [{ type: 3, id: 7, textContent: css }] },
      ],
    },
  },
});

describe('packing', () => {
  it('sends each large stylesheet once, as a reference after that', () => {
    expect(css.length).toBeGreaterThan(CSS_REF_MIN);
    const sent = new Set<string>();
    const refs = new Set<string>();
    const fresh: Record<string, string> = {};
    const first = packJson([snapshot(1)], sent, refs, fresh);
    const hash = hashText(css);
    expect(Object.keys(fresh)).toEqual([hash]);
    expect(first).toContain(`"_cssText":"${CSS_REF}${hash}"`);
    // Inside <style>: a reference too. Small sheets and ordinary text stay as they are.
    expect(first.match(new RegExp(CSS_REF, 'g'))).toHaveLength(2);
    expect(first).toContain(small);
    // Three copies of the sheet become one (the paragraph, which is ordinary text).
    expect(first.length).toBeLessThan(css.length * 1.5);

    const again: Record<string, string> = {};
    packJson([snapshot(2)], sent, new Set(), again);
    expect(again).toEqual({});
    expect([...refs]).toEqual([hash]);
  });

  it('puts the stylesheets back when unpacking', () => {
    const fresh: Record<string, string> = {};
    const json = packJson([snapshot(1)], new Set(), new Set(), fresh);
    expect(unpackJson(json, new Map(Object.entries(fresh)))).toEqual([snapshot(1)]);
    // An unknown one becomes empty rather than a broken reference.
    expect(JSON.stringify(unpackJson(json, new Map()))).not.toContain(CSS_REF);
  });

  it('gzips and back, much smaller for snapshots', async () => {
    const text = JSON.stringify([snapshot(1), snapshot(2)]);
    const blob = await gzip(text);
    expect(blob.size).toBeLessThan(text.length / 5);
    expect(await gunzip(blob)).toBe(text);
  });
});

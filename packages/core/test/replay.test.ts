import { describe, expect, it } from 'vitest';
import { flowFiles, flowJson, flowTimeline, inspectFlow, PAGE_LOAD_TAG, querySelectorAll, ReplayDom, type FlowFile, type FlowIssue, type ReplayEvent } from '../src/index.js';

const T0 = Date.parse('2026-11-18T10:00:00.000Z');

// A filter panel: clicking Apply puts it in a loading state that never ends, and the list empties.
const el = (id: number, tagName: string, attributes: Record<string, string>, childNodes: unknown[] = []) => ({ type: 2, id, tagName, attributes, childNodes });
const text = (id: number, textContent: string) => ({ type: 3, id, textContent });
const events: ReplayEvent[] = [
  { type: 4, timestamp: T0 + 10, data: { href: 'https://shop.test/products', width: 1280, height: 800 } },
  {
    type: 2, timestamp: T0 + 20, data: {
      node: {
        type: 0, id: 1, childNodes: [
          el(2, 'html', {}, [
            el(3, 'head', {}, [el(4, 'style', { _cssText: 'body{}' })]),
            el(5, 'body', {}, [
              el(6, 'div', { class: 'filter-panel' }, [
                el(7, 'button', { 'data-testid': 'apply-filters' }, [text(8, 'Apply')]),
                el(9, 'input', { type: 'text', name: 'q' }),
              ]),
              el(10, 'ul', { class: 'results' }, [el(11, 'li', {}, [text(12, 'Red shoe')]), el(13, 'li', {}, [text(14, 'Blue shoe')])]),
              el(15, 'span', { class: 'count' }, [text(16, '2 items')]),
            ]),
          ]),
        ],
      },
    },
  },
  { type: 3, timestamp: T0 + 1000, data: { source: 5, id: 9, text: '***', isChecked: false } },
  { type: 3, timestamp: T0 + 1200, data: { source: 5, id: 9, text: '****', isChecked: false } },
  { type: 3, timestamp: T0 + 2000, data: { source: 2, type: 2, id: 8, x: 10, y: 10 } },
  { type: 3, timestamp: T0 + 2300, data: { source: 0, texts: [{ id: 16, value: '0 items' }], attributes: [{ id: 6, attributes: { class: 'filter-panel is-loading' } }], removes: [{ parentId: 10, id: 11 }, { parentId: 10, id: 13 }], adds: [] } },
  { type: 3, timestamp: T0 + 2400, data: { source: 0, texts: [], attributes: [], removes: [], adds: [{ parentId: 10, nextId: null, node: el(20, 'li', { class: 'empty' }, [text(21, 'No results')]) }] } },
];

const file: FlowFile = {
  flow: { startedAt: new Date(T0).toISOString(), durationMs: 5000, page: { url: 'https://shop.test/products', title: 'Shop' } },
  steps: [{ id: 'n1', comment: 'Spinner never stops', flow: { step: 1, t: 3000 }, target: { elements: [{ selector: '.filter-panel' }] } }],
  events: [{ t: 2100, kind: 'network', message: 'POST /api/filter 500', count: 1 }],
  replay: { format: 'rrweb', version: '2.2.0', events },
};

describe('replay', () => {
  it('rebuilds the page from the snapshot and mutations', () => {
    const dom = new ReplayDom();
    events.forEach((e) => dom.apply(e));
    expect(dom.url).toBe('https://shop.test/products');
    expect(querySelectorAll(dom.root, 'ul.results > li')!.map((n) => n.attrs.class)).toEqual(['empty']);
    expect(querySelectorAll(dom.root, '[data-testid="apply-filters"]')).toHaveLength(1);
    expect(querySelectorAll(dom.root, 'div:has(p)')).toBeNull();
  });

  it('tells what was clicked and what changed after', () => {
    const tl = flowTimeline(file);
    const click = tl.find((m) => m.kind === 'click')!;
    expect(click.text).toBe('Clicked button[data-testid="apply-filters"] "Apply"');
    expect(click.after).toEqual(expect.arrayContaining([
      expect.stringContaining('div.filter-panel "Apply" got class is-loading'),
      expect.stringContaining('text of span.count "2 items" changed to "0 items"'),
      expect.stringContaining('2 elements removed from ul.results'),
    ]));
    // Keystrokes in one field are one line.
    expect(tl.filter((m) => m.kind === 'input')).toHaveLength(1);
    expect(tl.map((m) => m.kind)).toEqual(['page', 'input', 'click', 'network', 'step']);
  });

  it('returns the HTML at a step, around its element', () => {
    const out = inspectFlow(file, { step: 1, around: 0 });
    expect(out).toContain('Step 1: Spinner never stops at 0:03.0');
    expect(out).toContain('<div class="filter-panel is-loading">');
    expect(out).toContain('<input type="text" name="q" value="****">');
    expect(inspectFlow(file, { at: 1500, selector: 'ul.results' , around: 0 })).toContain('Red shoe');
    expect(inspectFlow(file, { step: 4 })).toBe('There is no step 4. Steps: 1.');
    expect(inspectFlow({ ...file, replay: undefined })).toContain('video only');
    expect(inspectFlow(file, { at: 4000 })).not.toContain('body{}');
  });

  it('puts the events in flow.json and attaches flow-replay.html', () => {
    const f: FlowIssue = {
      title: 't', description: '', video: new Blob(['v']), fileName: 'flow.mp4', page: { url: 'https://shop.test/', title: '' },
      startedAt: new Date(T0).toISOString(), size: { width: 10, height: 10 },
      replay: { events, version: '2.2.0', html: new Blob(['<html>'], { type: 'text/html' }) },
    };
    expect((flowJson(f) as { replay: { events: unknown[] } }).replay.events).toHaveLength(events.length);
    expect(flowFiles(f).map((x) => x.name)).toEqual(['flow.json', 'flow-replay.html']);
    expect(flowFiles({ ...f, replay: undefined }).map((x) => x.name)).toEqual(['flow.json']);
  });
});

describe('page loads in the timeline', () => {
  const meta = (ts: number, href = 'https://shop.test/products') => ({ type: 4, timestamp: T0 + ts, data: { href, width: 1280, height: 800 } });
  const snap = (ts: number) => ({ type: 2, timestamp: T0 + ts, data: { node: { type: 0, id: 1, childNodes: [] } } });
  const base = { flow: { startedAt: new Date(T0).toISOString() } };

  it('uses the recorder\'s marks: a new piece\'s snapshot isn\'t a page load', () => {
    const tl = flowTimeline({ ...base, replay: { format: 'rrweb', version: '2.2.0', events: [
      meta(0), snap(1), { type: 5, timestamp: T0, data: { tag: PAGE_LOAD_TAG, payload: { href: 'https://shop.test/products' } } },
      meta(30_000), snap(30_001), // a new piece
      meta(60_000), snap(60_001), { type: 5, timestamp: T0 + 60_000, data: { tag: PAGE_LOAD_TAG, payload: { href: 'https://shop.test/products' } } }, // a reload
    ] } }).filter((m) => m.kind === 'page');
    expect(tl.map((m) => m.t)).toEqual([0, 60_000]);
  });

  it('without marks (older recordings), a snapshot is a page load only when the address changes', () => {
    const tl = flowTimeline({ ...base, replay: { format: 'rrweb', version: '2.2.0', events: [
      meta(0), snap(1), meta(30_000), snap(30_001), meta(40_000, 'https://shop.test/cart'), snap(40_001),
    ] } }).filter((m) => m.kind === 'page');
    expect(tl.map((m) => m.text)).toEqual(['Page: https://shop.test/products', 'Page: https://shop.test/cart']);
  });
});

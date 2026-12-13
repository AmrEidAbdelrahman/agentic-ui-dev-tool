import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AdapterRegistry, areaTarget, buildAnchors, buildSelector, captureElement, createAnnotation,
  hashRoute, isHashedClass, mergeComponentInfo, onPage, pageInfo, relocate, sanitizeUrl, textTarget, toMarkdown,
  type Adapter, type ElementInfo,
} from '../src/index.js';

const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector(sel) as T;

beforeEach(() => {
  document.body.innerHTML = '';
});

describe('isHashedClass', () => {
  it.each(['sc-AxjAm', 'css-1x2y3z', 'css-1x2y3z-Button', '_button_1x2y3_4', 'Button_primary__a1B2c', 'card-a8f3k2'])(
    'drops %s',
    (c) => expect(isHashedClass(c)).toBe(true),
  );
  it.each(['btn', 'btn-primary', 'px-4', 'md:grid-cols-12', 'text-2xl', 'bg-[#1a2b3c]', 'w-1/2', 'filter-panel'])(
    'keeps %s',
    (c) => expect(isHashedClass(c)).toBe(false),
  );
});

describe('privacy', () => {
  it('drops query and hash from urls', () => {
    expect(sanitizeUrl('http://localhost:5173/orders?token=abc#x')).toBe('http://localhost:5173/orders');
  });

  it('keeps allowlisted attributes and href paths only', () => {
    document.body.innerHTML = `
      <a id="a" href="/orders/1?secret=1" data-user="bob" title="Open">Order</a>
      <a id="m" href="mailto:bob@example.com">Mail</a>`;
    expect(buildAnchors($('#a')).attributes).toEqual({ href: '/orders/1', title: 'Open' });
    expect(buildAnchors($('#m')).attributes).toBeUndefined();
  });

  it('never captures password fields or their labels', async () => {
    document.body.innerHTML = `
      <label for="pw" id="l">Your password</label><input id="pw" type="password">
      <label id="wrap"><span id="s">Secret</span><input type="password"></label>`;
    expect(await captureElement($('#pw'))).toBeNull();
    expect(await captureElement($('#l'))).toBeNull();
    expect(await captureElement($('#s'))).toBeNull();
  });

  it('skips ignored subtrees', async () => {
    document.body.innerHTML = `
      <div id="card"><p>Visible</p><p data-agentic-ui-ignore>bob@example.com</p></div>
      <div data-agentic-ui-ignore><button id="b">x</button></div>`;
    expect(buildAnchors($('#card')).text).toBe('Visible');
    expect(await captureElement($('#b'))).toBeNull();
  });

  it('caps visible text at 120 characters', () => {
    document.body.innerHTML = `<p id="p">${'word '.repeat(100)}</p>`;
    expect(buildAnchors($('#p')).text!.length).toBeLessThanOrEqual(120);
  });
});

describe('buildSelector', () => {
  it('prefers data-testid, then id, then aria-label', () => {
    document.body.innerHTML = `
      <button data-testid="apply" id="x">Apply</button>
      <button id="cancel">Cancel</button>
      <button aria-label="Close">×</button>`;
    expect(buildSelector($('[data-testid]'))).toBe('[data-testid="apply"]');
    expect(buildSelector($('#cancel'))).toBe('#cancel');
    expect(buildSelector($('[aria-label]'))).toBe('button[aria-label="Close"]');
  });

  it('ignores React useId ids and anchors paths at a stable ancestor', () => {
    document.body.innerHTML = `
      <section data-testid="filters">
        <div class="row css-1abc2d"><span id=":r1:">A</span><span>B</span></div>
      </section>`;
    const sel = buildSelector($('section span:nth-of-type(2)'));
    expect(sel).toBe('[data-testid="filters"] > div.row > span:nth-of-type(2)');
    expect(document.querySelectorAll(sel)).toHaveLength(1);
  });

  it('builds selectors that resolve uniquely for every element', () => {
    document.body.innerHTML = `
      <ul><li><a>One</a></li><li><a>Two</a></li><li class="x"><a>Three</a></li></ul>
      <ul><li><a>One</a></li></ul>`;
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      const found = document.querySelectorAll(buildSelector(el));
      expect(found).toHaveLength(1);
      expect(found[0]).toBe(el);
    }
  });

  it('works inside open shadow roots', async () => {
    document.body.innerHTML = `<my-widget id="w"></my-widget>`;
    const shadow = $('#w').attachShadow({ mode: 'open' });
    shadow.innerHTML = `<button data-testid="inner">Go</button>`;
    const info = await captureElement(shadow.querySelector('button')!);
    expect(info?.selector).toBe('[data-testid="inner"]');
    expect(info?.shadowHost).toBe('#w');
    expect(relocate(info!)).toBe(shadow.querySelector('button'));
  });
});

describe('relocate', () => {
  it('falls back to anchors when the selector breaks, and detaches when nothing matches', async () => {
    document.body.innerHTML = `<div><button class="apply">Apply filters</button></div>`;
    const info = (await captureElement($('button')))!;
    document.body.innerHTML = `<main><div><button class="apply-v2">Apply filters</button></div></main>`;
    const stale: ElementInfo = { ...info, selector: 'div > button.apply' };
    expect(relocate(stale)).toBe($('button'));
    document.body.innerHTML = `<p>gone</p>`;
    expect(relocate(stale)).toBeNull();
  });

  it('never moves a note to a different element that its positional selector now matches', async () => {
    document.body.innerHTML = `<section id="list"><div><span>Invoice 1001</span></div><div><span>Invoice 1002</span></div></section>`;
    const info = (await captureElement($('#list > div:nth-of-type(2) > span')))!;
    expect(info.selector).toContain('nth-of-type(2)');
    // The list changed: the selector now matches another invoice.
    document.body.innerHTML = `<section id="list"><div><span>Invoice 1003</span></div><div><span>Refund 9</span></div><div><span>Invoice 1002</span></div></section>`;
    expect(relocate(info)?.textContent).toBe('Invoice 1002');
    // Gone: detached, not attached to whatever sits there now.
    document.body.innerHTML = `<section id="list"><div><span>Invoice 1003</span></div><div><span>Refund 9</span></div></section>`;
    expect(relocate(info)).toBeNull();
  });

  it('keeps an element whose only change is a number, and trusts a test id', async () => {
    document.body.innerHTML = `<div><p class="count">3 active</p></div><button data-testid="save">Save</button>`;
    const count = (await captureElement($('p')))!;
    const save = (await captureElement($('button')))!;
    document.body.innerHTML = `<div><p class="count">12 active</p></div><button data-testid="save">Save changes</button>`;
    expect(relocate(count)?.textContent).toBe('12 active');
    expect(relocate(save)?.textContent).toBe('Save changes');
    // Another element with the same selector but other text and test id isn't it.
    document.body.innerHTML = `<div><p class="count">Archived</p></div><button data-testid="cancel">Save</button>`;
    expect(relocate(count)).toBeNull();
  });
});

describe('onPage', () => {
  const note = (url: string, extra: { hashRoute?: string; query?: Record<string, string> } = {}) => ({
    page: { url, title: '', viewport: { width: 1, height: 1, dpr: 1 }, colorScheme: 'light' as const, ...(extra.hashRoute !== undefined ? { hashRoute: extra.hashRoute } : {}) },
    ...(extra.query ? { details: { query: extra.query } } : {}),
  });

  it('reads the route out of a hash, not an ordinary anchor', () => {
    expect(hashRoute('#/orders/12?tab=a')).toBe('#/orders/12');
    expect(hashRoute('#!/orders/')).toBe('#!/orders');
    expect(hashRoute('#/')).toBe('#');
    expect(hashRoute('#section-2')).toBe('');
    expect(hashRoute('')).toBe('');
  });

  it('matches the path, the hash route and the URL parameters the site keeps', () => {
    expect(onPage(note('https://shop.test/orders'), 'https://shop.test/orders/?utm=x')).toBe(true);
    expect(onPage(note('https://shop.test/orders'), 'https://shop.test/invoices')).toBe(false);
    expect(onPage(note('https://shop.test/orders'), 'https://other.test/orders')).toBe(false);
    expect(onPage(note('https://staging.test/orders'), 'http://localhost:5173/orders', { anyOrigin: true })).toBe(true);
    // Hash-routed apps: the same path, other pages.
    expect(onPage(note('https://shop.test/', { hashRoute: '#/orders' }), 'https://shop.test/#/orders?x=1')).toBe(true);
    expect(onPage(note('https://shop.test/', { hashRoute: '#/orders' }), 'https://shop.test/#/invoices')).toBe(false);
    expect(onPage(note('https://shop.test/', { hashRoute: '#/orders' }), 'https://shop.test/')).toBe(false);
    // Notes from before hash routes were recorded keep matching by path.
    expect(onPage(note('https://shop.test/'), 'https://shop.test/#/invoices')).toBe(true);
    // Pages told apart by a parameter the site keeps.
    expect(onPage(note('https://shop.test/index.php', { query: { page: 'orders' } }), 'https://shop.test/index.php?page=orders&sort=a')).toBe(true);
    expect(onPage(note('https://shop.test/index.php', { query: { page: 'orders' } }), 'https://shop.test/index.php?page=invoices')).toBe(false);
  });

  it('records the hash route with the page', () => {
    history.replaceState({}, '', '/app#/orders/7?draft=1');
    expect(pageInfo().hashRoute).toBe('#/orders/7');
    expect(pageInfo().url).not.toContain('#');
    history.replaceState({}, '', '/');
    expect(pageInfo().hashRoute).toBeUndefined();
  });
});

describe('adapters', () => {
  it('merges fields from several adapters in registration order', () => {
    const merged = mergeComponentInfo([
      { framework: 'react', name: 'Button', hierarchy: ['App', 'FilterPanel', 'Button'] },
      { framework: 'attributes', name: 'Ignored', source: { file: 'src/ui/Button.tsx', line: 8 } },
    ]);
    expect(merged).toEqual({
      framework: 'react', name: 'Button', hierarchy: ['App', 'FilterPanel', 'Button'],
      source: { file: 'src/ui/Button.tsx', line: 8 },
    });
    expect(mergeComponentInfo([null, null])).toBeUndefined();
  });

  it('times out slow adapters, survives throwing ones, and re-checks detect', async () => {
    vi.useFakeTimers();
    let present = false;
    const slow: Adapter = { name: 'slow', detect: () => true, resolve: () => new Promise(() => {}) };
    const broken: Adapter = { name: 'broken', detect: () => true, resolve: () => { throw new Error('x'); } };
    const late: Adapter = {
      name: 'late', detect: () => present, resolve: () => ({ framework: 'late', name: 'Late', hierarchy: ['Late'] }),
      route: () => '/orders/:id',
    };
    const registry = new AdapterRegistry([slow, broken, late]);
    document.body.innerHTML = `<div id="d"></div>`;

    const first = registry.resolve($('#d'));
    await vi.advanceTimersByTimeAsync(500);
    expect(await first).toBeUndefined();

    present = true;
    const second = registry.resolve($('#d'));
    await vi.advanceTimersByTimeAsync(500);
    expect((await second)?.name).toBe('Late');
    expect(registry.route()).toBe('/orders/:id');
    vi.useRealTimers();
  });
});

describe('targets', () => {
  const rect = (x: number, y: number, w: number, h: number) =>
    () => ({ x, y, width: w, height: h, top: y, left: x, right: x + w, bottom: y + h, toJSON() {} }) as DOMRect;

  it('area selection keeps outermost elements fully inside, up to 20', async () => {
    document.body.innerHTML = `<div id="outer"><span id="inner">a</span></div><p id="out">b</p>`;
    $('#outer').getBoundingClientRect = rect(10, 10, 50, 50);
    $('#inner').getBoundingClientRect = rect(15, 15, 10, 10);
    $('#out').getBoundingClientRect = rect(200, 200, 10, 10);
    const t = await areaTarget({ x: 0, y: 0, width: 100, height: 100 });
    expect(t.kind === 'area' && t.elements.map((e) => e.selector)).toEqual(['#outer']);

    document.body.innerHTML = Array.from({ length: 25 }, (_, i) => `<i id="i${i}"></i>`).join('');
    document.querySelectorAll('i').forEach((el) => (el.getBoundingClientRect = rect(1, 1, 1, 1)));
    const many = await areaTarget({ x: 0, y: 0, width: 10, height: 10 });
    expect(many.kind === 'area' && [many.elements.length, many.omitted]).toEqual([20, 5]);
  });

  it('text selection uses the nearest common ancestor', async () => {
    document.body.innerHTML = `<p id="p"><b>Hello</b> <i>world</i></p>`;
    const range = document.createRange();
    range.setStart($('b').firstChild!, 0);
    range.setEnd($('i').firstChild!, 5);
    const t = await textTarget(range);
    expect(t?.kind === 'text' && [t.text, t.element.selector]).toEqual(['Hello world', '#p']);
  });
});

describe('toMarkdown', () => {
  it('formats an annotation the way the spec shows', async () => {
    document.body.innerHTML = `<button data-testid="filter-apply">Apply filters</button>`;
    const react: Adapter = {
      name: 'react', detect: () => true,
      resolve: () => ({
        framework: 'react', name: 'Button', hierarchy: ['App', 'OrdersPage', 'FilterPanel', 'Button'],
        callSite: { file: 'src/features/orders/FilterPanel.tsx', line: 42 },
        source: { file: 'src/ui/Button.tsx', line: 8 },
      }),
    };
    const registry = new AdapterRegistry([react]);
    const el = (await captureElement($('button'), { registry }))!;
    const a = createAnnotation({
      comment: 'Make this button full width on mobile',
      page: { ...pageInfo(window), url: 'http://localhost:5173/orders', viewport: { width: 390, height: 844, dpr: 3 } },
      target: { kind: 'element', elements: [el] },
    });
    expect(a.status).toBe('draft');
    expect(toMarkdown([a])).toBe(
      [
        '## UI annotations (1)',
        '',
        '### 1. Button: "Apply filters" button',
        `ID: ${a.id}`,
        'Comment: Make this button full width on mobile',
        'Page: http://localhost:5173/orders (390x844)',
        'Element: [data-testid="filter-apply"]',
        'Component: App > OrdersPage > FilterPanel > Button',
        'Call site: src/features/orders/FilterPanel.tsx:42',
        'Component source: src/ui/Button.tsx:8',
        '',
      ].join('\n'),
    );
  });

  it('adds search hints when there is no source location', async () => {
    document.body.innerHTML = `<button class="apply">Apply</button>`;
    const el = (await captureElement($('button')))!;
    const a = createAnnotation({ comment: 'x', page: pageInfo(window), target: { kind: 'element', elements: [el] } });
    expect(toMarkdown([a])).toContain('Search for: text "Apply", classes apply');
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Annotation, Handler } from '@agentic-ui/core';
import { init, linkLabel, MARKER_ATTRIBUTE, unfileWords, type ToolbarStorage } from '../src/index.js';
import { AnnotationStore, readSettings } from '../src/store.js';

const annotation = (id: string, extra: Partial<Annotation> = {}): Annotation => ({
  schemaVersion: 1, id, createdAt: '2026-11-12T00:00:00Z', comment: 'c', status: 'draft',
  page: { url: `${location.origin}/`, title: '', viewport: { width: 1, height: 1, dpr: 1 }, colorScheme: 'light' },
  target: { kind: 'element', elements: [] },
  ...extra,
});

/** An async storage like chrome.storage, with change events from "elsewhere". */
function asyncStorage(initial: Record<string, unknown> = {}) {
  const data = new Map(Object.entries(initial));
  const watchers = new Map<string, Set<(v: unknown) => void>>();
  const storage: ToolbarStorage = {
    get: async (k) => data.get(k),
    set: async (k, v) => { data.set(k, v); },
    watch: (k, cb) => {
      const set = watchers.get(k) ?? new Set();
      set.add(cb);
      watchers.set(k, set);
      return () => set.delete(cb);
    },
  };
  const external = (k: string, v: unknown) => { data.set(k, v); watchers.get(k)?.forEach((cb) => cb(v)); };
  return { storage, data, external };
}

describe('AnnotationStore with async storage', () => {
  it('loads asynchronously, keeps notes added before the load, and follows external changes', async () => {
    const { storage, data, external } = asyncStorage({ k: [annotation('stored')] });
    const store = new AnnotationStore('k', storage);
    expect(store.all()).toEqual([]);
    store.add(annotation('early'));
    await store.ready;
    expect(store.all().map((a) => a.id)).toEqual(['stored', 'early']);
    store.update('stored', { comment: 'edited' });
    await Promise.resolve();
    expect((data.get('k') as Annotation[])[0]?.comment).toBe('edited');
    const fn = vi.fn();
    store.subscribe(fn);
    external('k', [annotation('from-side-panel')]);
    expect(store.all().map((a) => a.id)).toEqual(['from-side-panel']);
    expect(fn).toHaveBeenCalled();
  });

  it('reads settings from async storage', async () => {
    const { storage } = asyncStorage({ s: { position: 'top-left' } });
    const s = readSettings('s', { theme: 'light' }, storage);
    expect(s).toBeInstanceOf(Promise);
    expect(await s).toMatchObject({ position: 'top-left', theme: 'light' });
  });
});

describe('toolbar Phase 2 options', () => {
  afterEach(() => { document.documentElement.removeAttribute(MARKER_ATTRIBUTE); document.querySelectorAll('agentic-ui-toolbar').forEach((n) => n.remove()); });

  it('sets the npm marker by default and not when told', () => {
    const tb = init({});
    expect(document.documentElement.getAttribute(MARKER_ATTRIBUTE)).toBe('0.1');
    tb.destroy();
    expect(document.documentElement.hasAttribute(MARKER_ATTRIBUTE)).toBe(false);
    const ext = init({ marker: false });
    expect(document.documentElement.hasAttribute(MARKER_ATTRIBUTE)).toBe(false);
    ext.destroy();
  });

  it('mounts a closed shadow root when asked', () => {
    const tb = init({ shadowMode: 'closed' });
    expect(document.querySelector('agentic-ui-toolbar')!.shadowRoot).toBeNull();
    tb.destroy();
  });

  it('applies per-note results as they arrive: filed notes leave the drafts, failed ones stay', async () => {
    const { storage, data } = asyncStorage({ 'agentic-ui:p:annotations': [annotation('a'), annotation('b')] });
    const handler: Handler = {
      name: 'jira', label: 'Send to Jira', schemaVersions: [1], twoWay: false,
      async send(batch, ctx) {
        expect(batch.map((x) => x.id)).toEqual(['a', 'b']);
        await ctx.onResult?.({ id: 'a', ok: true, link: 'https://acme.atlassian.net/browse/SHOP-1', extensions: { jira: { key: 'SHOP-1' } } });
        return { ok: false, message: 'b failed', results: [{ id: 'a', ok: true, link: 'https://acme.atlassian.net/browse/SHOP-1' }, { id: 'b', ok: false }] };
      },
    };
    const tb = init({ project: 'p', storage, handlers: [handler] });
    await new Promise((r) => setTimeout(r, 10));
    const host = document.querySelector('agentic-ui-toolbar')!.shadowRoot!;
    (host.querySelector('[data-handler="jira"]') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 10));
    const saved = data.get('agentic-ui:p:annotations') as Annotation[];
    expect(saved[0]).toMatchObject({ status: 'draft', sentTo: ['jira'], extensions: { jira: { key: 'SHOP-1' }, links: { jira: 'https://acme.atlassian.net/browse/SHOP-1' } } });
    expect(saved[1]?.sentTo).toBeUndefined();
    // Only b is still a draft to send.
    expect(host.querySelector('[data-handler="jira"]')!.getAttribute('title')).toBe('Send 1 draft note');
    tb.destroy();
  });

  it('adds extras from enrich before saving, with the UI hidden for the capture', async () => {
    document.body.innerHTML = '<button data-testid="go">Go</button>';
    let hiddenDuring = '';
    const tb = init({
      enrich: async (a, ctx) => {
        const restore = await ctx.hideUi();
        hiddenDuring = document.querySelector<HTMLElement>('agentic-ui-toolbar')!.style.visibility;
        restore();
        return { ...a, build: { env: 'staging' } };
      },
    });
    tb.setAnnotating(true);
    const btn = document.querySelector('button')!;
    btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, composed: true }));
    btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, composed: true }));
    await new Promise((r) => setTimeout(r, 10));
    const root = document.querySelector('agentic-ui-toolbar')!.shadowRoot!;
    root.querySelector('textarea')!.value = 'Bigger';
    root.querySelector('textarea')!.dispatchEvent(new Event('input'));
    (([...root.querySelectorAll('button')].find((b) => b.textContent === 'Add note'))!).click();
    await new Promise((r) => setTimeout(r, 60));
    expect(hiddenDuring).toBe('hidden');
    expect(document.querySelector<HTMLElement>('agentic-ui-toolbar')!.style.visibility).toBe('');
    expect(tb.annotations[0]).toMatchObject({ comment: 'Bigger', build: { env: 'staging' } });
    tb.destroy();
  });

  it('in a closed shadow root, typing the shortcut keys into a note does not toggle annotate mode', async () => {
    document.body.innerHTML = '<button>Go</button>';
    const shadows: ShadowRoot[] = [];
    const attach = Element.prototype.attachShadow;
    const spy = vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (this: Element, init: ShadowRootInit) {
      const r = attach.call(this, init);
      shadows.push(r);
      return r;
    });
    const tb = init({ shadowMode: 'closed' });
    spy.mockRestore();
    tb.setAnnotating(true);
    const btn = document.querySelector('button')!;
    btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, composed: true }));
    btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, composed: true }));
    await new Promise((r) => setTimeout(r, 10));
    const textarea = shadows[0]!.querySelector('textarea')!;
    textarea.focus();
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'A', code: 'KeyA', altKey: true, shiftKey: true, bubbles: true, composed: true }));
    expect(tb.isAnnotating()).toBe(true);
    tb.destroy();
  });

  it('shows extra note fields, applies their values, and reports them after saving', async () => {
    localStorage.clear();
    document.body.innerHTML = '<button>Go</button>';
    const after = vi.fn();
    const tb = init({
      noteFields: [
        {
          id: 'who', label: 'Assignee', kind: 'select',
          options: async () => [{ value: 'd', label: 'Default' }, { value: 'sam', label: 'Sam' }],
          initial: () => 'd',
          apply: (a, v) => (v === 'd' ? a : { ...a, extensions: { ...a.extensions, who: v } }),
        },
        { id: 'now', label: 'Send now', kind: 'checkbox', initial: () => false },
        { id: 'hidden', label: 'Hidden', kind: 'checkbox', visible: async () => false, initial: () => true },
      ],
      afterSave: after,
    });
    tb.setAnnotating(true);
    const btn = document.querySelector('button')!;
    btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, composed: true }));
    btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, composed: true }));
    await new Promise((r) => setTimeout(r, 20));
    const root = document.querySelector('agentic-ui-toolbar')!.shadowRoot!;
    const textarea = root.querySelector('textarea')!;
    textarea.value = 'Bigger';
    textarea.dispatchEvent(new Event('input'));
    const select = root.querySelector<HTMLSelectElement>('[data-field="who"]')!;
    expect([...select.options].map((o) => o.textContent)).toEqual(['Default', 'Sam']);
    expect(root.querySelector('[data-field="hidden"]')).toBeNull();
    select.value = 'sam';
    select.dispatchEvent(new Event('change'));
    const box = root.querySelector<HTMLInputElement>('[data-field="now"]')!;
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    // A redraw keeps what was typed and chosen.
    tb.notify('redraw');
    expect(root.querySelector('textarea')!.value).toBe('Bigger');
    ([...root.querySelectorAll('button')].find((b) => b.textContent === 'Add note'))!.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(tb.annotations[0]?.extensions).toEqual({ who: 'sam' });
    expect(after).toHaveBeenCalledWith(expect.objectContaining({ comment: 'Bigger' }), { who: 'sam', now: true }, tb);
    tb.destroy();
  });

  it('send() sends only the chosen drafts', async () => {
    const sent: string[][] = [];
    const { storage } = asyncStorage({ 'agentic-ui:q:annotations': [annotation('a'), annotation('b')] });
    const handler: Handler = {
      name: 'jira', label: 'Jira', schemaVersions: [1], twoWay: false,
      async send(batch) { sent.push(batch.map((x) => x.id)); return { ok: true, results: batch.map((x) => ({ id: x.id, ok: true, link: `https://j/browse/${x.id}` })) }; },
    };
    const tb = init({ project: 'q', storage, handlers: [handler] });
    await new Promise((r) => setTimeout(r, 10));
    await tb.send('jira', ['b']);
    expect(sent).toEqual([['b']]);
    tb.destroy();
  });

  it('a send made while another is running waits its turn instead of being dropped', async () => {
    const sent: string[][] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { storage } = asyncStorage({ 'agentic-ui:q:annotations': [annotation('a'), annotation('b')] });
    const handler: Handler = {
      name: 'jira', label: 'Jira', schemaVersions: [1], twoWay: false,
      async send(batch) {
        sent.push(batch.map((x) => x.id));
        if (sent.length === 1) await gate;
        return { ok: true, results: batch.map((x) => ({ id: x.id, ok: true, link: `https://j/browse/${x.id}` })) };
      },
    };
    const tb = init({ project: 'q', storage, handlers: [handler] });
    await new Promise((r) => setTimeout(r, 10));
    const first = tb.send('jira', ['a']);
    const second = tb.send('jira', ['b']);
    // Asking again for a note that the first send files sends nothing twice.
    const again = tb.send('jira', ['a']);
    await new Promise((r) => setTimeout(r, 10));
    expect(sent).toEqual([['a']]);
    release();
    await Promise.all([first, second, again]);
    expect(sent).toEqual([['a'], ['b']]);
    tb.destroy();
  });

  it('hides new-only fields when editing, and reloads select choices each time a popover opens', async () => {
    localStorage.clear();
    document.body.innerHTML = '<button>Go</button>';
    let people = [{ value: 'ada', label: 'Ada' }];
    const after = vi.fn();
    const tb = init({
      noteFields: [
        { id: 'who', label: 'Assignee', kind: 'select', options: async () => people, initial: () => 'ada' },
        { id: 'now', label: 'Send now', kind: 'checkbox', newOnly: true, initial: () => true },
      ],
      afterSave: after,
    });
    tb.setAnnotating(true);
    const btn = document.querySelector('button')!;
    // jsdom has no layout; give the element a box so its pin is drawn.
    btn.getBoundingClientRect = () => ({ x: 10, y: 10, width: 50, height: 20, top: 10, left: 10, right: 60, bottom: 30, toJSON() {} });
    const click = () => {
      btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, composed: true }));
      btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, composed: true }));
    };
    click();
    await new Promise((r) => setTimeout(r, 20));
    const root = document.querySelector('agentic-ui-toolbar')!.shadowRoot!;
    expect(root.querySelector('[data-field="now"]')).not.toBeNull();
    const textarea = root.querySelector('textarea')!;
    textarea.value = 'Bigger';
    textarea.dispatchEvent(new Event('input'));
    ([...root.querySelectorAll('button')].find((b) => b.textContent === 'Add note'))!.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(after).toHaveBeenLastCalledWith(expect.anything(), { who: 'ada', now: true }, tb);

    // The list changed meanwhile (say, a new project in settings): the next popover shows it.
    people = [{ value: 'sam', label: 'Sam' }];
    (root.querySelector('.pin') as HTMLElement).click();
    await new Promise((r) => setTimeout(r, 20));
    expect(root.querySelector('[data-field="now"]')).toBeNull();
    const select = root.querySelector<HTMLSelectElement>('[data-field="who"]')!;
    expect([...select.options].map((o) => o.textContent)).toContain('Sam');
    ([...root.querySelectorAll('button')].find((b) => b.textContent === 'Save'))!.click();
    expect(after).toHaveBeenLastCalledWith(expect.anything(), { who: 'ada' }, tb);
    tb.destroy();
  });

  it('marks pins Claude is working on or waiting on, and answers from the popover', async () => {
    document.body.innerHTML = '<button data-testid="go">Go</button>';
    document.querySelector('button')!.getBoundingClientRect = () => ({ x: 10, y: 100, width: 50, height: 20, top: 100, left: 10, right: 60, bottom: 120, toJSON() {} });
    const el = { selector: '[data-testid="go"]', tag: 'button', rect: { x: 10, y: 100, width: 50, height: 20 }, anchors: { testId: 'go', text: 'Go' } };
    const note = annotation('a', { status: 'pending', sentTo: ['mcp'], target: { kind: 'element', elements: [el] } as Annotation['target'] });
    const { storage, data } = asyncStorage({ 'agentic-ui:p:annotations': [note] });
    let emit!: (u: import('@agentic-ui/core').StatusUpdate) => void;
    const answer = vi.fn(async () => {});
    const handler: Handler = {
      name: 'mcp', label: 'Send to Claude Code', schemaVersions: [1], twoWay: true,
      send: async () => ({ ok: true }), onUpdate: (cb) => { emit = cb; return () => {}; }, answer,
    };
    const tb = init({ project: 'p', storage, handlers: [handler] });
    await new Promise((r) => setTimeout(r, 20));
    const root = document.querySelector('agentic-ui-toolbar')!.shadowRoot!;
    const pin = () => root.querySelector<HTMLElement>('.pin')!;
    const settle = () => new Promise((r) => setTimeout(r, 30));

    emit({ id: 'a', status: 'acknowledged' });
    await settle();
    expect(pin().className).toBe('pin s-acknowledged working');

    emit({ id: 'a', status: 'acknowledged', ask: { id: 'q1', kind: 'question', text: 'Which blue?', options: ['Primary', 'Sky'] } });
    await settle();
    expect(pin().className).toBe('pin s-acknowledged asking');
    pin().click();
    await settle();
    expect(root.querySelector('.popover .status')!.textContent).toBe('Needs your answer');
    expect(root.querySelector('.ask-text')!.textContent).toBe('Which blue?');
    ([...root.querySelectorAll<HTMLButtonElement>('.ask-options button')].find((b) => b.textContent === 'Sky'))!.click();
    await settle();
    expect(answer).toHaveBeenCalledWith('a', { askId: 'q1', text: 'Sky' });
    expect((data.get('agentic-ui:p:annotations') as Annotation[])[0]!.ask).toBeUndefined();
    expect(pin().className).toBe('pin s-acknowledged working');

    emit({ id: 'a', status: 'acknowledged', ask: { id: 'abcde', kind: 'permission', text: 'Claude wants to use Bash: Run tests', detail: '{"command":"pnpm test"}' } });
    await settle();
    expect(root.querySelector('.ask-detail')!.textContent).toBe('{"command":"pnpm test"}');
    root.querySelector<HTMLButtonElement>('[data-action="allow"]')!.click();
    await settle();
    expect(answer).toHaveBeenLastCalledWith('a', { askId: 'abcde', behavior: 'allow' });

    emit({ id: 'a', status: 'resolved', reply: 'Done', ask: null });
    await settle();
    expect(pin().className).toBe('pin s-resolved');
    tb.destroy();
  });

  it("shows an edge alert for a question whose pin the user can't see, toward the pin, without taking over", async () => {
    document.body.innerHTML = '<input id="typing"><button data-testid="far">Far</button>';
    const far = document.querySelector('button')!;
    let top = 2000;
    far.getBoundingClientRect = () => ({ x: 10, y: top, width: 50, height: 20, top, left: 10, right: 60, bottom: top + 20, toJSON() {} });
    const farEl = { selector: '[data-testid="far"]', tag: 'button', rect: { x: 10, y: 2000, width: 50, height: 20 }, anchors: { testId: 'far', text: 'Far' } };
    const goneEl = { selector: '[data-testid="gone"]', tag: 'button', rect: { x: 10, y: 100, width: 50, height: 20 }, anchors: { testId: 'gone', text: 'Gone' } };
    const page = (path: string) => ({ url: `${location.origin}${path}`, title: '', viewport: { width: 1, height: 1, dpr: 1 }, colorScheme: 'light' as const });
    const notes = [
      annotation('a', { status: 'acknowledged', sentTo: ['mcp'], page: page('/'), target: { kind: 'element', elements: [farEl] } as Annotation['target'] }),
      annotation('b', { status: 'acknowledged', sentTo: ['mcp'], page: page('/settings'), target: { kind: 'element', elements: [goneEl] } as Annotation['target'] }),
    ];
    const { storage } = asyncStorage({ 'agentic-ui:p:annotations': notes });
    let emit!: (u: import('@agentic-ui/core').StatusUpdate) => void;
    const answer = vi.fn(async () => {});
    const handler: Handler = {
      name: 'mcp', label: 'Send to Claude Code', schemaVersions: [1], twoWay: true,
      send: async () => ({ ok: true }), onUpdate: (cb) => { emit = cb; return () => {}; }, answer,
    };
    const tb = init({ project: 'p', storage, handlers: [handler] });
    await new Promise((r) => setTimeout(r, 20));
    const root = document.querySelector('agentic-ui-toolbar')!.shadowRoot!;
    const settle = () => new Promise((r) => setTimeout(r, 30));
    const alert = () => root.querySelector<HTMLElement>('.edge-alert')!;
    const typing = document.getElementById('typing') as HTMLInputElement;
    typing.focus();

    // Below the fold: an alert at the bottom edge; the card stays closed and the keyboard stays put.
    emit({ id: 'a', status: 'acknowledged', ask: { id: 'q1', kind: 'question', text: 'Which blue? '.repeat(80) } });
    await settle();
    expect(alert().hidden).toBe(false);
    expect(alert().classList.contains('bottom')).toBe(true);
    expect(alert().querySelector('.ea-where')!.textContent).toBe(' · Note 1, below');
    expect(root.querySelector<HTMLElement>('.popover')!.hidden).toBe(true);
    expect(document.activeElement).toBe(typing);

    // Scrolled into view: the pin says it, so the alert goes for good.
    top = 100;
    window.dispatchEvent(new Event('scroll'));
    await settle();
    expect(alert().hidden).toBe(true);

    // A permission request on another page: at the top, answered right from the alert.
    emit({ id: 'b', status: 'acknowledged', ask: { id: 'p1', kind: 'permission', text: 'Claude wants to use Bash' } });
    await settle();
    expect(alert().classList.contains('top')).toBe(true);
    expect(alert().querySelector('.ea-where')!.textContent).toBe(' · Note 2 on /settings');
    alert().querySelector<HTMLButtonElement>('[data-action="allow"]')!.click();
    await settle();
    expect(answer).toHaveBeenCalledWith('b', { askId: 'p1', behavior: 'allow' });
    expect(alert().hidden).toBe(true);

    // A new question there: Answer opens the note's card; dismissing instead keeps it away.
    emit({ id: 'b', status: 'acknowledged', ask: { id: 'q2', kind: 'question', text: 'Sure?' } });
    await settle();
    alert().querySelector<HTMLButtonElement>('[data-action="show-ask"]')!.click();
    await settle();
    expect(root.querySelector('.popover .ask-text')!.textContent).toBe('Sure?');
    expect(root.querySelector('.popover')!.classList.contains('docked')).toBe(true); // at the right side, where the alert was
    expect(root.querySelector('.elsewhere a')!.textContent).toBe('/settings');
    expect(alert().hidden).toBe(true);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); // the card has no Close button
    await settle();
    expect(root.querySelector<HTMLElement>('.popover')!.hidden).toBe(true);
    emit({ id: 'b', status: 'acknowledged', ask: { id: 'q3', kind: 'question', text: 'Really?' } });
    await settle();
    alert().querySelector<HTMLButtonElement>('[data-action="dismiss-ask"]')!.click();
    await settle();
    expect(alert().hidden).toBe(true);
    tb.destroy();
  });

  it('keeps a pin across redraws, and holds the hovered pin still while its element moves', async () => {
    localStorage.clear();
    document.body.innerHTML = '<button>Go</button>';
    const btn = document.querySelector('button')!;
    let top = 100;
    btn.getBoundingClientRect = () => ({ x: 10, y: top, width: 50, height: 20, top, left: 10, right: 60, bottom: top + 20, toJSON() {} });
    const tb = init({});
    tb.setAnnotating(true);
    btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, composed: true }));
    btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, composed: true }));
    await new Promise((r) => setTimeout(r, 20));
    const root = document.querySelector('agentic-ui-toolbar')!.shadowRoot!;
    const textarea = root.querySelector('textarea')!;
    textarea.value = 'Bigger';
    textarea.dispatchEvent(new Event('input'));
    ([...root.querySelectorAll('button')].find((b) => b.textContent === 'Add note'))!.click();
    await new Promise((r) => setTimeout(r, 20));
    const redraw = async () => { window.dispatchEvent(new Event('resize')); await new Promise((r) => setTimeout(r, 30)); };

    const pin = root.querySelector<HTMLElement>('.pin')!;
    expect(pin.style.translate).toBe('48px 88px');
    await redraw();
    expect(root.querySelector('.pin')).toBe(pin); // same element: hover and clicks survive

    // Under the cursor, the pin holds still even if the element moves (e.g. a hover effect)...
    pin.dispatchEvent(new PointerEvent('pointerenter'));
    top = 140;
    await redraw();
    expect(pin.style.translate).toBe('48px 88px');
    // ...and follows it again once the cursor leaves.
    pin.dispatchEvent(new PointerEvent('pointerleave'));
    await redraw();
    expect(pin.style.translate).toBe('48px 128px');
    tb.destroy();
  });

  it('offers a Comment button for selected text, and the note is about those words', async () => {
    localStorage.clear();
    document.body.innerHTML = '<p id="p">Your order ships in <b>two days</b>.</p><input id="i" value="typed text">';
    // jsdom has no layout: give ranges a box.
    const box = { x: 20, y: 200, width: 80, height: 16, top: 200, left: 20, right: 100, bottom: 216, toJSON() {} };
    Range.prototype.getBoundingClientRect = () => box as DOMRect;
    Range.prototype.getClientRects = () => [box] as unknown as DOMRectList;
    const tb = init({});
    const root = document.querySelector('agentic-ui-toolbar')!.shadowRoot!;
    const ask = root.querySelector<HTMLButtonElement>('[data-action="comment-selection"]')!;
    const select = (node: Node, from: number, to: number) => {
      const r = document.createRange();
      r.setStart(node, from); r.setEnd(node, to);
      getSelection()!.removeAllRanges(); getSelection()!.addRange(r);
      window.dispatchEvent(new MouseEvent('mouseup'));
    };
    const tick = () => new Promise((r) => setTimeout(r, 20));

    // Text in a form field never gets the button.
    (document.getElementById('i') as HTMLInputElement).focus();
    select(document.getElementById('i')!, 0, 0);
    await tick();
    expect(ask.hidden).toBe(true);

    select(document.getElementById('p')!.firstChild!, 5, 17); // "order ships "
    await tick();
    expect(ask.hidden).toBe(false);
    expect(ask.style.translate).toBe('10px 162px'); // centered above the words (100px wide without layout)
    ask.click();
    await tick();
    expect(ask.hidden).toBe(true);
    const textarea = root.querySelector('textarea')!;
    textarea.value = 'Say when exactly';
    textarea.dispatchEvent(new Event('input'));
    ([...root.querySelectorAll('button')].find((b) => b.textContent === 'Add note'))!.click();
    await tick();
    expect(tb.annotations[0]?.target).toMatchObject({ kind: 'text', text: 'order ships' });
    // The words are highlighted.
    window.dispatchEvent(new Event('resize'));
    await new Promise((r) => setTimeout(r, 30));
    expect(root.querySelectorAll('.mark').length).toBeGreaterThan(0);

    // In annotate mode, clicks pick elements instead: no button.
    tb.setAnnotating(true);
    select(document.getElementById('p')!.firstChild!, 0, 4);
    await tick();
    expect(ask.hidden).toBe(true);
    tb.destroy();
  });

  it('the Notes button opens the host\'s own view, or the toolbar\'s list when the host can\'t', async () => {
    localStorage.clear();
    const root = () => document.querySelector('agentic-ui-toolbar')!.shadowRoot!;
    const list = () => root().querySelector<HTMLButtonElement>('[data-action="list"]')!;
    const tick = () => new Promise((r) => setTimeout(r, 10));

    let tb = init({ openNotes: async () => true });
    list().click();
    await tick();
    expect(list().getAttribute('aria-expanded')).toBe('false'); // shown by the host instead
    tb.destroy();

    tb = init({ openNotes: async () => false });
    list().click();
    await tick();
    expect(list().getAttribute('aria-expanded')).toBe('true'); // the host couldn't: the toolbar's list
    tb.destroy();
  });

  it('lets the user pick the annotation color, used for pins and highlights', async () => {
    localStorage.clear();
    document.body.innerHTML = '<button>Go</button>';
    const tb = init({ settingsKey: 'agentic-ui:colors:settings' });
    const root = document.querySelector('agentic-ui-toolbar')!.shadowRoot!;
    const top = root.querySelector<HTMLElement>('.root')!;
    expect(top.style.getPropertyValue('--mark')).toBe(''); // the theme's purple
    root.querySelector<HTMLButtonElement>('[data-action="settings"]')!.click();
    const red = root.querySelector<HTMLButtonElement>('.swatch[aria-label="Red"]')!;
    red.click();
    expect(top.style.getPropertyValue('--mark')).toBe('#e5484d');
    expect(root.querySelector('.swatch[aria-label="Red"]')!.getAttribute('aria-checked')).toBe('true');
    expect(JSON.parse(localStorage.getItem('agentic-ui:colors:settings')!).color).toBe('#e5484d'); // remembered
    root.querySelector<HTMLButtonElement>('.swatch[aria-label="Purple"]')!.click();
    expect(top.style.getPropertyValue('--mark')).toBe('');
    tb.destroy();
  });

  it('labels Jira links by key', () => {
    expect(linkLabel('https://acme.atlassian.net/browse/SHOP-142')).toBe('SHOP-142');
    expect(linkLabel('https://acme.slack.com/archives/C1/p1731000000000100')).toBe('Slack');
    expect(linkLabel('https://github.com/acme/shop/issues/12')).toBe('#12');
    expect(linkLabel('https://github.com/acme/shop/pull/12')).toBe('12');
    expect(linkLabel('https://gitlab.acme.com/web/shop/-/issues/7')).toBe('#7');
    expect(linkLabel('https://linear.app/acme/issue/ENG-12/make-the-button-wide')).toBe('ENG-12');
    expect(linkLabel('nope')).toBe('link');
    expect(linkLabel('https://dev.azure.com/acme/Shop/_workitems/edit/1234')).toBe('#1234');
  });
});

describe('unfileWords', () => {
  it('says delete for Jira and close for GitHub, together when a note went to both', () => {
    expect(unfileWords([{ where: 'Jira', records: ['SHOP-1'] }])).toMatchObject({ question: 'Also delete SHOP-1 in Jira?', both: 'Delete note and SHOP-1', keep: 'Keep issue' });
    const gh = unfileWords([{ where: 'GitHub', records: ['#12'], closes: true }]);
    expect(gh).toMatchObject({ question: 'Also close #12 in GitHub?', both: 'Delete note and close #12' });
    expect(gh.detail).toContain('can be reopened');
    const both = unfileWords([{ where: 'Jira', records: ['SHOP-1'] }, { where: 'GitHub', records: ['#12'], closes: true }]);
    expect(both).toMatchObject({ question: 'Also delete SHOP-1 in Jira and close #12 in GitHub?', both: 'Delete note and its records', keep: 'Keep issues' });
  });
});

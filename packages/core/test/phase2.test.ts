import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AdapterRegistry, applyResult, createAnnotation, filedToDelete, isUnsent, pageInfo, PROBE_ATTRIBUTE, remoteAdapters, serveAdapters,
  splitSecrets, validateConfig, filedUnlinked, WindowChannel, elementTarget, toMarkdown,
  type Adapter, type ConfigSchema,
} from '../src/index.js';

const schema: ConfigSchema = {
  type: 'object',
  properties: {
    site: { type: 'string', title: 'Jira site', format: 'uri' },
    email: { type: 'string', title: 'Email', format: 'email' },
    token: { type: 'string', title: 'API token', writeOnly: true },
    perBatch: { type: 'boolean', title: 'One issue per batch', default: false },
    kind: { type: 'string', title: 'Kind', enum: ['classic', 'scoped'], default: 'classic' },
  },
  required: ['site', 'email', 'token'],
};

describe('validateConfig', () => {
  it('fills defaults and trims', () => {
    const r = validateConfig(schema, { site: ' https://acme.atlassian.net ', email: 'a@b.co', token: 'x' });
    expect(r).toEqual({ ok: true, value: { site: 'https://acme.atlassian.net', email: 'a@b.co', token: 'x', perBatch: false, kind: 'classic' } });
  });

  it('names each bad field', () => {
    const r = validateConfig(schema, { site: 'acme', email: 'nope', kind: 'oauth', perBatch: 'yes' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(Object.keys(r.errors).sort()).toEqual(['email', 'kind', 'perBatch', 'site', 'token']);
  });

  it('coerces form strings', () => {
    const r = validateConfig(schema, { site: 'https://a.atlassian.net', email: 'a@b.co', token: 't', perBatch: 'true' });
    expect(r.ok && r.value.perBatch).toBe(true);
  });

  it('requires a field shown only for some settings only while it is shown', () => {
    const s: ConfigSchema = {
      type: 'object',
      properties: {
        mode: { type: 'string', title: 'Mode', enum: ['a', 'b'], default: 'a' },
        token: { type: 'string', title: 'Token', 'x-show-if': { field: 'mode', equals: 'a' } },
        url: { type: 'string', title: 'URL', 'x-show-if': { field: 'mode', equals: 'b' } },
      },
      required: ['token', 'url'],
    };
    const a = validateConfig(s, {});
    expect(!a.ok && Object.keys(a.errors)).toEqual(['token']);
    const b = validateConfig(s, { mode: 'b' });
    expect(!b.ok && Object.keys(b.errors)).toEqual(['url']);
    expect(validateConfig(s, { mode: 'b', url: 'x' }).ok).toBe(true);
  });

  it('splits secrets from plain settings', () => {
    expect(splitSecrets(schema, { site: 's', token: 't' })).toEqual({ plain: { site: 's' }, secrets: { token: 't' } });
  });
});

describe('applyResult', () => {
  const base = () => {
    document.body.innerHTML = '<button>Go</button>';
    return createAnnotation({ comment: 'x', page: pageInfo(window), target: { kind: 'text', text: 'Go', element: { selector: 'button', tag: 'button', rect: { x: 0, y: 0, width: 1, height: 1 }, anchors: {} } } });
  };

  it('files an annotation with a link and keeps it a draft', () => {
    const a = applyResult(base(), { name: 'jira', twoWay: false }, { ok: true, link: 'https://x/browse/SHOP-1', extensions: { jira: { key: 'SHOP-1' } } });
    expect(a.status).toBe('draft');
    expect(a.sentTo).toEqual(['jira']);
    expect(a.extensions).toEqual({ jira: { key: 'SHOP-1' }, links: { jira: 'https://x/browse/SHOP-1' } });
    expect(isUnsent(a)).toBe(false);
  });

  it('leaves clipboard copies as unsent drafts, and two-way sends pending', () => {
    expect(isUnsent(applyResult(base(), { name: 'clipboard', twoWay: false }, { ok: true }))).toBe(true);
    expect(applyResult(base(), { name: 'mcp', twoWay: true }, { ok: true }).status).toBe('pending');
  });

  it('tracks sending per destination, so a note filed in one can go to another', () => {
    const jira = { name: 'jira', twoWay: false, files: true };
    const linear = { name: 'linear', twoWay: false, files: true };
    const clip = { name: 'clipboard', twoWay: false };
    const filed = applyResult(base(), jira, { ok: true, link: 'https://x/browse/SHOP-1' });
    expect(isUnsent(filed, jira)).toBe(false);
    expect(isUnsent(filed, linear)).toBe(true);
    expect(isUnsent(filed, { name: 'mcp', twoWay: true })).toBe(true);
    // Copying stays limited to drafts.
    expect(isUnsent(filed, clip)).toBe(false);
    expect(isUnsent(base(), clip)).toBe(true);
    const sentToAgent = applyResult(base(), { name: 'mcp', twoWay: true }, { ok: true });
    expect(isUnsent(sentToAgent, { name: 'mcp', twoWay: true })).toBe(false);
    expect(isUnsent(sentToAgent, jira)).toBe(true);
  });

  it('takes a note filed with nothing to link to (a Slack webhook post) out of the drafts', () => {
    const slack = { name: 'slack', twoWay: false, files: true };
    const posted = applyResult(base(), slack, { ok: true, filed: true });
    expect(filedUnlinked(posted)).toEqual(['slack']);
    expect(isUnsent(posted)).toBe(false);
    expect(isUnsent(posted, slack)).toBe(false);
    expect(isUnsent(posted, { name: 'jira', twoWay: false, files: true })).toBe(true);
    expect(filedUnlinked(applyResult(base(), slack, { ok: true, filed: true, link: 'https://x' }))).toEqual([]);
  });

  it('ignores failed results', () => {
    const a = base();
    expect(applyResult(a, { name: 'jira', twoWay: false }, { ok: false })).toBe(a);
  });
});

describe('filedToDelete', () => {
  const base = (id: string) => {
    document.body.innerHTML = '<button>Go</button>';
    return { ...createAnnotation({ comment: 'x', page: pageInfo(window), target: { kind: 'text', text: 'Go', element: { selector: 'button', tag: 'button', rect: { x: 0, y: 0, width: 1, height: 1 }, anchors: {} } } }), id };
  };
  const filed = (id: string, key: string) => applyResult(base(id), { name: 'jira', twoWay: false }, { ok: true, link: `https://x/browse/${key}` });

  it('takes an issue only when every note filed in it is being deleted, and never a flow step', () => {
    const a = filed('a', 'SHOP-1');
    const b = filed('b', 'SHOP-2');
    const c = filed('c', 'SHOP-2');
    const step = { ...filed('s', 'SHOP-3'), flow: { id: 'f', step: 1, t: 0 } };
    const all = [a, b, c, step, base('d')];
    expect(filedToDelete([a], all, 'jira').map((x) => x.id)).toEqual(['a']);
    expect(filedToDelete([b], all, 'jira')).toEqual([]);
    expect(filedToDelete([b, c], all, 'jira').map((x) => x.id)).toEqual(['b', 'c']);
    expect(filedToDelete([step], all, 'jira')).toEqual([]);
    expect(filedToDelete([a], all, 'mcp')).toEqual([]);
  });

  it("never takes a teammate's issue the user picked, and the agent is told its ticket", () => {
    const picked = { ...base('p'), extensions: { links: { jira: 'https://x/browse/SHOP-9' }, picked: 'SHOP-9', pickedFrom: 'jira' } };
    expect(filedToDelete([picked], [picked], 'jira')).toEqual([]);
    expect(toMarkdown([picked])).toContain('Ticket: SHOP-9 (https://x/browse/SHOP-9)');
    expect(toMarkdown([base('q')])).not.toContain('Ticket:');
  });
});

describe('adapters across worlds', () => {
  let main: WindowChannel;
  let iso: WindowChannel;
  beforeEach(() => {
    document.body.innerHTML = '<div id="app"><button data-testid="go">Go</button></div>';
    main = new WindowChannel('n1', 'main');
    iso = new WindowChannel('n1', 'isolated');
  });
  afterEach(() => { main.close(); iso.close(); });

  const fake = (detects = true): Adapter => ({
    name: 'fake',
    detect: () => detects,
    resolve: (el) => ({ framework: 'fake', name: el.getAttribute('data-testid') ?? '?', hierarchy: ['App', 'Go'] }),
    route: () => '/orders/:id',
  });

  it('resolves an element through the probe attribute and cleans up', async () => {
    serveAdapters(main, [fake()]);
    const registry = new AdapterRegistry(remoteAdapters(iso, ['fake']));
    const el = document.querySelector('button')!;
    const info = await registry.resolve(el);
    expect(info).toMatchObject({ framework: 'fake', name: 'go', hierarchy: ['App', 'Go'] });
    expect([...el.attributes].some((a) => a.name.startsWith(PROBE_ATTRIBUTE))).toBe(false);
    expect(registry.route()).toBe('/orders/:id');
  });

  it('feeds captures like a local adapter', async () => {
    serveAdapters(main, [fake()]);
    const target = await elementTarget([document.querySelector('button')!], { registry: new AdapterRegistry(remoteAdapters(iso, ['fake'])) });
    expect(target?.kind === 'element' && target.elements[0]?.component?.name).toBe('go');
  });

  it('returns null when the real adapter did not detect its framework', async () => {
    serveAdapters(main, [fake(false)]);
    const registry = new AdapterRegistry(remoteAdapters(iso, ['fake']));
    expect(await registry.resolve(document.querySelector('button')!)).toBeUndefined();
  });

  it('ignores messages with another nonce, and times out', async () => {
    const other = new WindowChannel('n2', 'main');
    serveAdapters(other, [fake()]);
    const [proxy] = remoteAdapters(iso, ['fake'], 50);
    expect(await proxy!.resolve(document.querySelector('button')!)).toBeNull();
    other.close();
  });

  it('prepare() warms the main world and caches the route', async () => {
    let prepared = false;
    serveAdapters(main, [{ ...fake(), prepare: () => { prepared = true; } }]);
    const [proxy] = remoteAdapters(iso, ['fake']);
    await proxy!.prepare!();
    expect(prepared).toBe(true);
    expect(proxy!.route!()).toBe('/orders/:id');
  });
});
